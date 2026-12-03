import app from "./index.js";
import { json } from "./util.js";

const paths = new Set([
  "/auth/start",
  "/auth/verify",
  "/auth/logout",
  "/me",
  "/v1/account/preferences",
  "/v1/mobile/languages",
  "/v1/mobile/translate",
  "/v1/mobile/polish",
  "/v1/vocab/sync",
]);

export default {
  scheduled: app.scheduled,
  fetch(request, env) {
    if (!paths.has(new URL(request.url).pathname)) {
      return json({ error: "Không tìm thấy." }, 404);
    }
    return app.fetch(request, env);
  },
};
