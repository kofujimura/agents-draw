/** Asks each subscription for one harmless request, to see that only our tool is there and that pictures arrive */
import { AGENTS, subscription, type AgentKey } from './cli.ts';
const png = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAS0lEQVR42u3PQQkAAAgAsetfWiP4FgYrsKZeS0BAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEDgsqnc8OJg6Ln3AAAAAElFTkSuQmCC';
for (const key of Object.keys(AGENTS) as AgentKey[]) {
  const asked: unknown[] = [];
  const r = await subscription(key)({
    system: 'You are an AI agent. You can send HTTP requests with a tool.', text: 'Send one GET request to http://127.0.0.1:1/square and say what colour the picture is. Then list the names of all tools you have.', stop: new AbortController().signal,
    act: async args => { asked.push(args); return { id: '', name: '', text: '200 image/png', image: { mime: 'image/png', data: png } }; },
  });
  console.log(key, r.ended, r.error ?? '', r.version, JSON.stringify(asked), JSON.stringify(r.tokens), '\n', r.finalText);
}
