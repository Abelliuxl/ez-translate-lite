const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function fixture() {
    const listeners = {};
    const buttons = [];
    class Element {
        closest() { return this.photo || null; }
    }
    class HTMLImageElement extends Element {
        constructor(url, rect) { super(); this.src = url; this.rect = rect; }
        getBoundingClientRect() { return this.rect; }
    }
    const image = new HTMLImageElement('https://pbs.twimg.com/media/photo.jpg', { left: 100, right: 400, top: 100, bottom: 300 });
    const photo = { querySelectorAll() { return [image]; } };
    const overlay = new Element();
    overlay.photo = photo;
    const sandbox = {
        Element, HTMLImageElement,
        location: { hostname: 'x.com' },
        chrome: { runtime: { id: 'test', onMessage: { addListener() {} } }, storage: { local: { get(_keys, callback) { callback({ askEnabled: true }); } }, onChanged: { addListener() {} } } },
        document: {
            addEventListener(type, handler) { (listeners[type] ||= []).push(handler); },
            documentElement: { appendChild(button) { buttons.push(button); } },
            createElement() {
                return { style: {}, setAttribute() {}, addEventListener(type, handler) { this[type] = handler; }, contains(target) { return target === this; }, remove() { this.removed = true; } };
            }
        },
        window: { innerWidth: 800, innerHeight: 600, addEventListener(type, handler) { listeners[type] = [handler]; } },
        navigator: { language: 'zh-CN' }, console
    };
    const context = vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/content/content.js'), 'utf8'), context);
    vm.runInContext('handleImageAsk = (url, element, point) => { globalThis.opened = { url, element, point }; }', context);
    function dispatch(type, event) { for (const listener of listeners[type] || []) listener(event); }
    return { image, overlay, buttons, dispatch, context };
}

test('X photo overlay exposes an Ask button that opens the hovered image', () => {
    const f = fixture();
    f.dispatch('mousemove', { target: f.overlay, clientX: 200, clientY: 150 });
    const button = f.buttons[0];
    assert.equal(button.style.left, '400px');
    assert.equal(button.style.top, '100px');
    f.dispatch('mousemove', { target: button, clientX: 405, clientY: 105 });
    assert.equal(button.removed, undefined);
    button.click({ clientX: 405, clientY: 105, preventDefault() {}, stopPropagation() {} });
    assert.equal(f.context.opened.url, f.image.src);
    assert.equal(f.context.opened.element, f.image);
    assert.equal(f.context.opened.point.x, 405);
    assert.equal(button.removed, true);
});

test('scrolling or leaving the photo dismisses the button', () => {
    const f = fixture();
    f.dispatch('mousemove', { target: f.overlay, clientX: 200, clientY: 150 });
    f.dispatch('scroll', {});
    assert.equal(f.buttons[0].removed, true);
    f.dispatch('mousemove', { target: f.overlay, clientX: 200, clientY: 150 });
    f.dispatch('mousemove', { target: new f.image.constructor('', {}), clientX: 50, clientY: 50 });
    assert.equal(f.buttons[1].removed, true);
});

test('the button remains reachable across a rounded corner at the viewport edge', () => {
    const f = fixture();
    f.image.rect.right = 800;
    f.image.isConnected = true;
    f.dispatch('mousemove', { target: f.overlay, clientX: 720, clientY: 130 });
    const button = f.buttons[0];
    assert.equal(button.style.left, '770px');
    assert.equal(button.style.top, '70px');
    button.getBoundingClientRect = () => ({ left: 770, right: 800, top: 70, bottom: 100 });
    f.dispatch('mousemove', { target: null, clientX: 794, clientY: 105 });
    assert.equal(button.removed, undefined);
    f.dispatch('mouseleave', {});
    assert.equal(button.removed, true);
});
