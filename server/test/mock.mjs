// Stands in for Anthropic and PayOS while testing with `wrangler dev`, so no
// real key or payment is involved. Port from MOCK_PORT (default 8799).
import { createServer } from "node:http";

let calls = 0;
createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    const send = (status, data) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(data));
    };
    if (req.url === "/v1/messages") {
      calls += 1;
      const input = JSON.parse(body);
      if (!req.headers["x-api-key"]) return send(401, { error: { message: "no key" } });
      const fix = JSON.stringify(input.output_config.format.schema.properties.changes ? { text: "I like it very much.", changes: [{ from: "very like", to: "like it very much", why: "word order" }], warning: "" } : { text: "Could you please send me the report?", warning: "" });
      return send(200, {
        stop_reason: "end_turn",
        content: [{ type: "thinking", thinking: "" }, { type: "text", text: fix }],
        usage: { input_tokens: 400, output_tokens: 60 },
      });
    }
    if (req.url === "/v2/payment-requests") {
      const input = JSON.parse(body);
      if (!input.signature || !req.headers["x-client-id"]) return send(401, { code: "01", desc: "unauthorized" });
      return send(200, { code: "00", desc: "success", data: { checkoutUrl: `https://pay.payos.vn/web/test-${input.orderCode}`, orderCode: input.orderCode, amount: input.amount } });
    }
    if (req.url === "/calls") return send(200, { calls });
    send(404, {});
  });
}).listen(Number(process.env.MOCK_PORT || 8799), "127.0.0.1");
