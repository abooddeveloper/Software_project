
import { test } from "node:test";
import assert from "node:assert/strict";
import app from "../dist/app.js";

test("GET /health should return 200", async () => {
  const server = app.listen(0);

  try {
    const address = server.address();

    const response = await fetch(
      `http://localhost:${address.port}/health`
    );

    const data = await response.json();

    assert.equal(response.status, 200);
    assert.equal(data.status, "OK");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
