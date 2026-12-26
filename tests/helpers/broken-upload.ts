/** What a request needs to carry a body that breaks off after `start`, as when the browser goes away. */
export function brokenUpload(start: string): RequestInit {
  return {
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(start));
        controller.error(new Error("connection reset"));
      },
    }),
    duplex: "half",
  } as RequestInit;
}
