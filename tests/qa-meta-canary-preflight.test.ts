import { describe, expect, it } from "vitest";
import { resolveMetaCallbackPreflight } from "../scripts/lib/meta-canary-preflight.mjs";

describe("preflight do canário Meta", () => {
  it("valida o override do número e o callback efetivo alterados pelo canário", () => {
    expect(
      resolveMetaCallbackPreflight(
        {
          meta: {
            appWebhookCallbackUrl:
              "https://smartzap.example.workers.dev/webhook",
            webhookCallbackUrl:
              "https://smartzap-staging.example.workers.dev/webhook",
            phoneWebhookCallbackUrl:
              "https://smartzap-staging.example.workers.dev/webhook",
            effectiveWebhookCallbackUrl:
              "https://smartzap-staging.example.workers.dev/webhook",
          },
        },
        "https://smartzap-staging.example.workers.dev",
      ),
    ).toEqual({
      expectedCallbackUrl:
        "https://smartzap-staging.example.workers.dev/webhook",
      callbackUrl:
        "https://smartzap-staging.example.workers.dev/webhook",
      appCallbackUrl:
        "https://smartzap.example.workers.dev/webhook",
      wabaCallbackUrl:
        "https://smartzap-staging.example.workers.dev/webhook",
      phoneCallbackUrl:
        "https://smartzap-staging.example.workers.dev/webhook",
      effectiveCallbackUrl:
        "https://smartzap-staging.example.workers.dev/webhook",
      callbackMatchesStaging: true,
    });
  });

  it("preserva o fallback da WABA quando o telefone e destino efetivo estão corretos", () => {
    const result = resolveMetaCallbackPreflight(
      {
        meta: {
          appWebhookCallbackUrl:
            "https://smartzap.example.workers.dev/webhook",
          webhookCallbackUrl:
            "https://smartzap.example.workers.dev/webhook",
          phoneWebhookCallbackUrl:
            "https://smartzap-staging.example.workers.dev/webhook",
          effectiveWebhookCallbackUrl:
            "https://smartzap-staging.example.workers.dev/webhook",
        },
      },
      "https://smartzap-staging.example.workers.dev/",
    );

    expect(result.callbackMatchesStaging).toBe(true);
    expect(result.callbackUrl).toBe(
      "https://smartzap-staging.example.workers.dev/webhook",
    );
  });

  it("reprova destino efetivo divergente mesmo com override do telefone correto", () => {
    expect(resolveMetaCallbackPreflight({ meta: {
      phoneWebhookCallbackUrl: "https://smartzap-staging.example.workers.dev/webhook",
      effectiveWebhookCallbackUrl: "https://smartzap.example.workers.dev/webhook",
    } }, "https://smartzap-staging.example.workers.dev").callbackMatchesStaging).toBe(false);
  });
});
