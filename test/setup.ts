// Node-only: the SDK's initSdk() fetches its WASM via a file: URL, which
// undici rejects. Polyfill file: fetch from local disk (tests only — in the
// browser this is a normal http fetch). Same workaround as our SDK spike.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const origFetch = globalThis.fetch;
globalThis.fetch = async (input: any, init?: any) => {
  const url = typeof input === "string" ? input : input?.url ?? String(input);
  if (url.startsWith("file:")) {
    const bytes = await readFile(fileURLToPath(url));
    return new Response(bytes, { headers: { "content-type": "application/wasm" } });
  }
  return origFetch(input, init);
};
