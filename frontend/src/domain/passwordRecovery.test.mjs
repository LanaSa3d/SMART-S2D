import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parsePasswordRecoveryUrl } from "./passwordRecovery.mjs";

describe("password recovery links", () => {
  it("reads an implicit recovery token and removes it from the clean URL", () => {
    const result = parsePasswordRecoveryUrl("https://smart-s2d.alaasi.dev/#access_token=header.payload.signature&type=recovery");
    assert.equal(result.isRecovery, true);
    assert.equal(result.accessToken, "header.payload.signature");
    assert.equal(result.cleanUrl.href, "https://smart-s2d.alaasi.dev/");
  });

  it("supports token-hash and OTP-token recovery links", () => {
    const hashResult = parsePasswordRecoveryUrl("https://smart-s2d.alaasi.dev/?token_hash=abc&type=recovery");
    const otpResult = parsePasswordRecoveryUrl("https://smart-s2d.alaasi.dev/?token=123456&type=recovery");
    assert.equal(hashResult.tokenHash, "abc");
    assert.equal(otpResult.token, "123456");
  });

  it("recognizes the app recovery marker and expired links", () => {
    const result = parsePasswordRecoveryUrl("https://smart-s2d.alaasi.dev/?recovery=1&error_code=otp_expired&error_description=Link+expired");
    assert.equal(result.isRecovery, true);
    assert.equal(result.expired, true);
    assert.equal(result.errorDescription, "Link expired");
  });

  it("treats every Supabase recovery error as an invalid link", () => {
    const result = parsePasswordRecoveryUrl("https://smart-s2d.alaasi.dev/?error=access_denied&error_description=Invalid+link");

    assert.equal(result.expired, true);
    assert.equal(result.errorDescription, "Invalid link");
  });
});
