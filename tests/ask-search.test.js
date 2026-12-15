const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function background(fetch) {
    const event = { addListener() {} };
    const context = {
        fetch, AbortSignal, importScripts() {},
        chrome: { runtime: { onInstalled: event, onMessage: event }, action: { onClicked: event } }
    };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/background/background.js'), 'utf8'), context);
    return context;
}

test('existing settings default to Tavily and disabled search stays off with Vision', async () => {
    const bg = background(() => assert.fail('unexpected network request'));
    const legacy = { askSearchEnabled: true, askTavilyApiKey: ' key ' };
    assert.equal(bg.getAskSearchConfig(legacy).provider, 'tavily');
    assert.equal(bg.getAskSearchConfig({ askSearchEnabled: true }), null);
    assert.equal(bg.getAskSearchConfig({ ...legacy, askSearchEnabled: false, askSearchProvider: 'exa' }), null);
    assert.ok(bg.buildAskToolDefinitions(null, true).every(t => t.function.name.endsWith('_image')));
    const res = await bg.executeAskTool({ toolName: 'web_search', search: null });
    assert.ok(res.error);
});

test('Exa uses hosted dynamic highlights, auto, and ten results without sending Tavily credentials', async () => {
    const results = Array.from({ length: 10 }, (_, i) => ({ url: 'https://example.org/' + i, highlights: ['a'.repeat(1500), 'b'] }));
    const bg = background((url, init) => {
        const endpoint = new URL(url);
        assert.equal(endpoint.origin + endpoint.pathname, 'https://mcp.exa.ai/mcp');
        assert.equal(endpoint.searchParams.get('dynamicHighlights'), 'true');
        assert.equal(endpoint.searchParams.get('tools'), 'web_search_advanced_exa');
        assert.equal(init.headers['x-api-key'], undefined);
        assert.ok(!JSON.stringify(init).includes('private-key'));
        const request = JSON.parse(init.body);
        assert.equal(request.method, 'tools/call');
        assert.equal(request.params.name, 'web_search_advanced_exa');
        assert.deepEqual(request.params.arguments, { query: 'example', numResults: 10, type: 'auto', enableHighlights: true });
        const rpc = { id: request.id, result: { content: [{ type: 'text', text: JSON.stringify({ results }) }] } };
        return new Response('event: message\r\ndata: ' + JSON.stringify(rpc) + '\r\n\r\n', { headers: { 'Content-Type': 'text/event-stream' } });
    });
    const search = bg.getAskSearchConfig({ askSearchEnabled: true, askSearchProvider: 'exa', askTavilyApiKey: 'private-key' });
    const tool = bg.buildAskToolDefinitions(search, false)[0].function;
    assert.equal(tool.parameters.properties.max_results, undefined);
    const res = await bg.executeAskTool({ toolName: tool.name, search, toolState: { searches: 0 }, emitToolStatus() {}, args: { query: 'example', max_results: 1 } });
    assert.equal(res.error, undefined);
    assert.equal(res.results.length, 10);
    assert.equal(res.results[0].content, results[0].highlights.join('\n'));
});

test('Exa reports rate limits and MCP errors without switching providers', async () => {
    const limited = background(() => new Response('', { status: 429 }));
    assert.equal((await limited.exaSearch('test')).status, 429);
    const failed = background(() => Response.json({ id: 1, error: { message: 'MCP error' } }));
    assert.equal((await failed.exaSearch('test')).error, 'MCP error');
});

test('optional Exa key goes only in the MCP header and clearing it restores free access', async () => {
    const requests = [];
    const bg = background((url, init) => {
        requests.push({ url, ...init });
        return new Response('', { status: 401 });
    });
    const settings = { askSearchEnabled: true, askSearchProvider: 'exa', askExaApiKey: ' exa-test ', askTavilyApiKey: 'tvly-test' };
    const execute = () => bg.executeAskTool({
        toolName: 'web_search', search: bg.getAskSearchConfig(settings), toolState: { searches: 0 },
        emitToolStatus() {}, args: { query: 'sample' }
    });
    assert.match((await execute()).error, /鉴权失败/);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].headers['x-api-key'], 'exa-test');
    assert.doesNotMatch(requests[0].url + requests[0].body, /exa-test|tvly-test/);
    assert.equal(bg.getAskSearchConfig({ ...settings, askSearchProvider: 'tavily' }).apiKey, 'tvly-test');
    settings.askExaApiKey = ' ';
    await execute();
    assert.equal(requests[1].headers['x-api-key'], undefined);
});
