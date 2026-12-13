const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function createFixture() {
    const listeners = new Map();
    const timers = new Map();
    let nextTimerId = 0;
    const events = [];
    const requests = [];
    const host = { isConnected: true };
    const state = { text: '选中的文字', host };
    const sandbox = {
        chrome: {
            runtime: { id: 'test', onMessage: { addListener() {} } },
            storage: {
                local: { get(_keys, callback) { callback({}); }, set() {} },
                onChanged: { addListener() {} }
            },
            i18n: { getMessage() { return ''; } }
        },
        document: {
            addEventListener(type, listener) { listeners.set(type, listener); }
        },
        window: {
            innerWidth: 1200,
            innerHeight: 800,
            getSelection() { return { toString: () => state.text }; },
            setTimeout(callback) {
                const timerId = ++nextTimerId;
                timers.set(timerId, callback);
                return timerId;
            },
            setInterval() { return 1; }
        },
        navigator: { language: 'zh-CN' },
        clearTimeout(timerId) { timers.delete(timerId); },
        clearInterval() {},
        state,
        events,
        requests,
        console
    };
    const context = vm.createContext(sandbox);
    const source = fs.readFileSync(path.join(__dirname, '../src/content/content.js'), 'utf8');
    vm.runInContext(source, context);
    vm.runInContext(`
        isTranslateUiTarget = () => false;
        resolveGestureTextControl = () => null;
        getEditableSelectionContext = () => state.text ? {
            type: 'contenteditable', element: state.host, selectedText: state.text
        } : null;
        getGestureTextControlSelectionContext = () => null;
        getRecentEditableSelectionContext = () => null;
        setLastSelectedText = () => {};
        createSelectionToolbar = () => {
            const toolbar = { remove() { events.push('toolbar removed'); } };
            actionToolbar = toolbar;
            events.push('toolbar shown');
        };
        showResultPopover = (_x, _y, _content, _loading, mode) => {
            currentDialogType = mode;
            resultPopover = {
                remove() { events.push('popover removed'); },
                querySelector() { return null; }
            };
            events.push('popover shown');
        };
        updateResultPopover = (text) => events.push('result: ' + text);
        requestCreation = (text, options) => new Promise((resolve, reject) => {
            requests.push({ text, requestId: options.requestId, resolve, reject });
        });
    `, context);

    function dispatch(type) {
        listeners.get(type)({ target: host, clientX: 100, clientY: 100 });
    }

    function flushTimers() {
        while (timers.size) {
            const [timerId, callback] = timers.entries().next().value;
            timers.delete(timerId);
            callback();
        }
    }

    return { context, state, events, requests, dispatch, flushTimers };
}

test('a repeated selection event does not replace the toolbar while it is being clicked', () => {
    const fixture = createFixture();
    fixture.dispatch('mouseup');
    fixture.flushTimers();
    assert.deepEqual(fixture.events, ['toolbar shown']);

    fixture.dispatch('select');
    fixture.flushTimers();
    assert.deepEqual(fixture.events, ['toolbar shown']);
});

test('a delayed selection event does not close a creation request', () => {
    const fixture = createFixture();
    fixture.dispatch('mouseup');
    fixture.flushTimers();
    vm.runInContext("handleCreationClick(100, 100, state.text)", fixture.context);
    const requestId = vm.runInContext('activeTranslationRequestId', fixture.context);

    fixture.dispatch('select');
    fixture.flushTimers();
    assert.deepEqual(fixture.events, ['toolbar shown', 'toolbar removed', 'popover shown']);
    assert.equal(vm.runInContext('currentDialogType', fixture.context), 'creation');
    assert.equal(vm.runInContext('activeTranslationRequestId', fixture.context), requestId);
});

test('an empty selection event does not close a creation request', () => {
    const fixture = createFixture();
    fixture.dispatch('mouseup');
    fixture.flushTimers();
    vm.runInContext("handleCreationClick(100, 100, state.text)", fixture.context);

    fixture.state.text = '';
    fixture.dispatch('select');
    fixture.flushTimers();
    assert.deepEqual(fixture.events, ['toolbar shown', 'toolbar removed', 'popover shown']);
    assert.equal(vm.runInContext('currentDialogType', fixture.context), 'creation');
});

test('a new mouse selection still closes the old result and opens a new toolbar', () => {
    const fixture = createFixture();
    fixture.dispatch('mouseup');
    fixture.flushTimers();
    vm.runInContext("handleCreationClick(100, 100, state.text)", fixture.context);

    fixture.dispatch('mousedown');
    fixture.state.text = '新选中的文字';
    fixture.dispatch('mouseup');
    fixture.flushTimers();
    assert.deepEqual(fixture.events, [
        'toolbar shown', 'toolbar removed', 'popover shown', 'popover removed', 'toolbar shown'
    ]);
});

test('a changed keyboard selection opens a new toolbar', () => {
    const fixture = createFixture();
    fixture.dispatch('mouseup');
    fixture.flushTimers();

    fixture.state.text = '新选中的文字';
    fixture.dispatch('select');
    fixture.flushTimers();
    assert.deepEqual(fixture.events, ['toolbar shown', 'toolbar removed', 'toolbar shown']);
});

test('the same text selected in another editor opens a new toolbar', () => {
    const fixture = createFixture();
    fixture.dispatch('mouseup');
    fixture.flushTimers();

    fixture.state.host = { isConnected: true };
    fixture.dispatch('select');
    fixture.flushTimers();
    assert.deepEqual(fixture.events, ['toolbar shown', 'toolbar removed', 'toolbar shown']);
});

test('late creation stream updates do not appear in a newer request', () => {
    const fixture = createFixture();
    fixture.dispatch('mouseup');
    fixture.flushTimers();
    vm.runInContext("handleCreationClick(100, 100, state.text)", fixture.context);

    vm.runInContext(`handleRuntimeMessage({
        type: 'creation_stream', requestId: 'old-request', stage: 'text', text: 'old result'
    })`, fixture.context);
    assert.equal(fixture.events.includes('result: old result'), false);

    vm.runInContext(`handleRuntimeMessage({
        type: 'creation_stream', requestId: activeTranslationRequestId, stage: 'text', text: 'new result'
    })`, fixture.context);
    assert.equal(fixture.events.includes('result: new result'), true);
});

test('a completed old creation request cannot overwrite a newer request', async () => {
    const fixture = createFixture();
    fixture.dispatch('mouseup');
    fixture.flushTimers();
    vm.runInContext("handleCreationClick(100, 100, 'first')", fixture.context);
    vm.runInContext("handleCreationClick(100, 100, 'second')", fixture.context);

    fixture.requests[0].resolve({ content: 'old result' });
    await Promise.resolve();
    assert.equal(fixture.events.includes('result: old result'), false);

    fixture.requests[1].resolve({ content: 'new result' });
    await Promise.resolve();
    assert.equal(fixture.events.includes('result: new result'), true);
});
