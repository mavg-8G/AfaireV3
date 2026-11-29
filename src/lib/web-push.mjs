import * as webPushModule from "web-push";

// CommonJS exposes its API through default, while ESM can expose it as named exports.
/** @type {typeof import("web-push") & { default?: typeof import("web-push") }} */
export const { default: webpush = webPushModule } = webPushModule;
