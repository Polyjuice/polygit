// A minimal editor: just enough of the Language Server Protocol to open files, change
// them without saving, and ask the TypeScript language server what an editor asks.

import { spawn } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const uriOf = (file) => pathToFileURL(file).href;

export async function startEditor(command, commandArguments, root) {
  const server = spawn(command, commandArguments, { cwd: root, stdio: ["pipe", "pipe", "pipe"] });
  let stderr = "";
  server.stderr.on("data", (chunk) => (stderr += chunk));

  let nextId = 1;
  const waiting = new Map(); // request id -> settle
  const published = new Map(); // uri -> { version, diagnostics }
  let onPublish = () => {};
  const versions = new Map(); // uri -> document version

  const send = (message) => {
    const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }));
    server.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
    server.stdin.write(body);
  };
  const request = (method, params, timeoutMs = 20_000) =>
    new Promise((settle, fail) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        waiting.delete(id);
        fail(new Error(`${method} got no answer within ${timeoutMs} ms\n${stderr.slice(-2000)}`));
      }, timeoutMs);
      waiting.set(id, (message) => {
        clearTimeout(timer);
        if (message.error) fail(Object.assign(new Error(`${method}: ${message.error.message}`), { code: message.error.code }));
        else settle(message.result);
      });
      send({ id, method, params });
    });
  const notify = (method, params) => send({ method, params });

  const handle = (message) => {
    if (message.id !== undefined && message.method === undefined) {
      waiting.get(message.id)?.(message);
      waiting.delete(message.id);
    } else if (message.id !== undefined) {
      // A request from the server. An editor answers these; a neutral answer is enough.
      const result = message.method === "workspace/configuration" ? (message.params?.items ?? []).map(() => null) : null;
      send({ id: message.id, result });
    } else if (message.method === "textDocument/publishDiagnostics") {
      published.set(message.params.uri, message.params);
      onPublish(message.params.uri);
    }
  };

  let buffered = Buffer.alloc(0);
  server.stdout.on("data", (chunk) => {
    buffered = Buffer.concat([buffered, chunk]);
    for (;;) {
      const headerEnd = buffered.indexOf("\r\n\r\n");
      if (headerEnd < 0) return;
      const length = Number(/Content-Length: (\d+)/i.exec(buffered.subarray(0, headerEnd).toString())?.[1]);
      if (buffered.length < headerEnd + 4 + length) return;
      const body = buffered.subarray(headerEnd + 4, headerEnd + 4 + length).toString();
      buffered = buffered.subarray(headerEnd + 4 + length);
      handle(JSON.parse(body));
    }
  });

  const realRoot = realpathSync(root);
  const initialized = await request("initialize", {
    processId: process.pid,
    rootUri: uriOf(realRoot),
    workspaceFolders: [{ uri: uriOf(realRoot), name: "workspace" }],
    capabilities: {
      workspace: { workspaceFolders: true, configuration: true },
      textDocument: {
        synchronization: { didSave: true },
        publishDiagnostics: { relatedInformation: true },
        diagnostic: { dynamicRegistration: false, relatedDocumentSupport: true },
        definition: { linkSupport: true },
        hover: { contentFormat: ["plaintext", "markdown"] },
      },
    },
  });
  notify("initialized", {});

  /** Open a file as an editor does: its text is sent to the server. */
  function open(file) {
    const uri = uriOf(file);
    versions.set(uri, 1);
    notify("textDocument/didOpen", {
      textDocument: { uri, languageId: "typescript", version: 1, text: readFileSync(file, "utf8") },
    });
  }

  /** Type into an open file without saving it. */
  function edit(file, text) {
    const uri = uriOf(file);
    versions.set(uri, versions.get(uri) + 1);
    notify("textDocument/didChange", {
      textDocument: { uri, version: versions.get(uri) },
      contentChanges: [{ text }],
    });
  }

  /** The errors an editor would underline in a file, as `TS<code> <message>`. */
  async function errorsIn(file) {
    const uri = uriOf(file);
    let items;
    try {
      const report = await request("textDocument/diagnostic", { textDocument: { uri } });
      items = report?.items ?? [];
    } catch (error) {
      if (error.code !== -32601) throw error;
      // No pull model: wait for what the server pushes next for this file.
      items = await new Promise((settle) => {
        const timer = setTimeout(() => settle(published.get(uri)?.diagnostics ?? []), 5_000);
        onPublish = (publishedUri) => {
          if (publishedUri !== uri) return;
          clearTimeout(timer);
          settle(published.get(uri).diagnostics);
        };
      });
    }
    return items
      .filter((item) => item.severity === undefined || item.severity === 1)
      .map((item) => `TS${item.code} ${String(item.message).split("\n")[0]}`);
  }

  /** Where "go to definition" leads from the first occurrence of `needle` in a file. */
  async function definitionOf(file, needle, offsetInNeedle = 0) {
    const text = readFileSync(file, "utf8");
    const index = text.indexOf(needle);
    if (index < 0) throw new Error(`"${needle}" is not in ${file}`);
    const before = text.slice(0, index + offsetInNeedle).split("\n");
    const position = { line: before.length - 1, character: before.at(-1).length };
    const result = await request("textDocument/definition", { textDocument: { uri: uriOf(file) }, position });
    const first = Array.isArray(result) ? result[0] : result;
    const uri = first?.targetUri ?? first?.uri;
    return uri ? realpathSync(fileURLToPath(uri)) : undefined;
  }

  async function close() {
    try {
      await request("shutdown", null, 5_000);
      notify("exit");
    } catch {
      // The server may already be gone.
    }
    server.kill("SIGKILL");
  }

  return { capabilities: initialized?.capabilities ?? {}, serverInfo: initialized?.serverInfo, open, edit, errorsIn, definitionOf, close };
}
