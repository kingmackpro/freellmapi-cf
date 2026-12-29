import express from "express";
import { createServer } from "node:http";
import { httpServerHandler } from "cloudflare:node";

// Runtime compatibility probe only. This deliberately does not import the
// original FreeLLMAPI route tree: its synchronous SQLite bootstrap and
// process-wide schedulers must be separated before it can be mounted here.
const app = express();
app.disable("x-powered-by");
app.get("/__bridge/health", (_request, response) => {
  response.status(200).json({
    status: "ok",
    runtime: "cloudflare-workers",
    bridge: "cloudflare:node/httpServerHandler",
  });
});
app.use((_request, response) => {
  response.status(404).json({
    error: { type: "not_found", message: "Bridge probe route not found" },
  });
});

const server = createServer(app);
export default httpServerHandler(server);
