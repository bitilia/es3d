// The stage's first module. In the compiler worker it keeps the messages that arrive
// while the WebAssembly kernels load: they use a top-level await, and a module worker
// delivers messages while it waits. compile-worker.js answers them once it takes over.

/** True inside a dedicated worker. */
export const inWorker = typeof WorkerGlobalScope !== 'undefined' && typeof self !== 'undefined' && self instanceof WorkerGlobalScope;

/** Messages that arrived before the compiler was ready, oldest first. */
export const early = [];

if (inWorker) self.onmessage = (e) => early.push(e);
