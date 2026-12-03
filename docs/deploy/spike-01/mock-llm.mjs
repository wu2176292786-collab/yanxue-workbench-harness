import http from 'node:http';

const PORT = Number(process.env.MOCK_LLM_PORT || 8899);
let requestCount = 0;

function completion(text) {
  return {
    id: 'chatcmpl-mock', object: 'chat.completion', created: Math.floor(Date.now() / 1000),
    model: 'mock-model',
    choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  };
}

function toolCompletion(name, args) {
  return {
    id: 'chatcmpl-mock', object: 'chat.completion', created: Math.floor(Date.now() / 1000),
    model: 'mock-model',
    choices: [{ index: 0, message: { role: 'assistant', content: null, tool_calls: [{ id: 'call_mock_1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: 'tool_calls' }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  };
}

function sse(res, obj, includeUsage = false) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  const msg = obj.choices[0].message;
  const delta = { role: 'assistant' };
  if (msg.tool_calls) {
    delta.tool_calls = msg.tool_calls.map((tc, i) => ({ index: i, id: tc.id, type: 'function', function: { name: tc.function.name, arguments: '' } }));
  } else {
    delta.content = '';
  }
  const chunk = (d, finish = null) => ({ id: obj.id, object: 'chat.completion.chunk', created: obj.created, model: obj.model, choices: [{ index: 0, delta: d, finish_reason: finish }] });
  res.write(`data: ${JSON.stringify(chunk(delta))}\n\n`);
  if (msg.tool_calls) {
    for (const [i, tc] of msg.tool_calls.entries()) {
      res.write(`data: ${JSON.stringify(chunk({ tool_calls: [{ index: i, function: { arguments: tc.function.arguments } }] }))}\n\n`);
    }
    res.write(`data: ${JSON.stringify(chunk({}, 'tool_calls'))}\n\n`);
  } else {
    // stream content in two pieces
    const parts = String(msg.content).match(/[\s\S]{1,8}/g) || [''];
    for (const p of parts) res.write(`data: ${JSON.stringify(chunk({ content: p }))}\n\n`);
    res.write(`data: ${JSON.stringify(chunk({}, 'stop'))}\n\n`);
  }
  if (includeUsage) res.write(`data: ${JSON.stringify({ id: obj.id, object: 'chat.completion.chunk', created: obj.created, model: obj.model, choices: [], usage: obj.usage })}\n\n`);
  res.write('data: [DONE]\n\n');
  res.end();
}

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && (req.url === '/v1/models' || req.url === '/models')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-model', object: 'model', owned_by: 'mock' }] }));
    return;
  }
  if (req.method === 'POST' && req.url === '/v1/chat/completions') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      requestCount += 1;
      let parsed = {};
      try { parsed = JSON.parse(body); } catch {}
      const msgs = parsed.messages || [];
      const last = msgs[msgs.length - 1] || {};
      const hasToolResult = last.role === 'tool';
      const userText = [...msgs].reverse().find((m) => m.role === 'user')?.content;
      const text = typeof userText === 'string' ? userText : JSON.stringify(userText ?? '');
      console.log(`[mock] req ${requestCount}: lastRole=${last.role} userText=${text.slice(0,120)} tools=${(parsed.tools||[]).length} stream=${parsed.stream}`);
      let result;
      if (!hasToolResult && Array.isArray(parsed.tools) && parsed.tools.some((t) => t?.function?.name === 'study_list_templates')) {
        const toolName = 'study_list_templates';
        result = toolCompletion(toolName, {});
        console.log(`[mock] request ${requestCount}: tool_call ${toolName} tools=${(parsed.tools||[]).map(t=>t?.function?.name).join(',')}`);
      } else {
        result = completion('这是 mock 模型的回复，用于内存与流程验证。');
        console.log(`[mock] request ${requestCount}: text (toolResult=${hasToolResult}) tools=${(parsed.tools||[]).map(t=>t?.function?.name).join(',')}`);
      }
      if (parsed.stream) sse(res, result, Boolean(parsed.stream_options?.include_usage));
      else { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(result)); }
    });
    return;
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: { message: 'not found' } }));
});
server.listen(PORT, '127.0.0.1', () => console.log(`[mock-llm] listening on ${PORT}`));
