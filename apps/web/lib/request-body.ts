type RequestBodyResult =
  | { status: "ok"; body: string }
  | { status: "too-large" }
  | { status: "unreadable" };

/** Read a body without ever buffering more than `maxBytes`. */
export async function readRequestBodyWithLimit(request: Request, maxBytes: number): Promise<RequestBodyResult> {
  if (!request.body) {
    return { status: "ok", body: "" };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let byteLength = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }

      byteLength += value.byteLength;
      if (byteLength > maxBytes) {
        try {
          await reader.cancel("Request body too large");
        } catch {
          // The stream may already have errored; the body is still rejected.
        }
        return { status: "too-large" };
      }
      chunks.push(value);
    }
  } catch {
    return { status: "unreadable" };
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return { status: "ok", body: new TextDecoder().decode(bytes) };
}
