import { describe, it, expect } from "vitest";
import { createRequire } from "module";
import { answerQuestion } from "./faqBot";

// The FAQs the store is seeded with.
const { faqs: seeded } = createRequire(import.meta.url)("../../../BE/Data/catalogSeed.js");
const faqs = seeded.map((f, i) => ({ id: String(i), ...f }));
const ask = (q) => answerQuestion(q, faqs);

describe("FAQ assistant", () => {
  it.each([
    ["do you have COD", "Is Cash on Delivery available?"],
    ["how many days for delivery", "How long does delivery take?"],
    ["is shipping free?", "Is shipping free?"],
    ["shipping charges", "Is shipping free?"],
    ["I want to cancel my order", "Can I cancel my order?"],
    ["when will i get my refund", "How long do refunds take?"],
    ["my bottle arrived broken", "What if my product arrives damaged?"],
    ["can I pay by UPI", "Which payment methods do you accept?"],
    ["need gst bill", "Will I get a GST invoice?"],
    ["when can I see results", "When will I see results?"],
    ["difference between men and women", "What is the difference between Men and Women therapies?"],
    ["is it ok for coloured hair", "Can I use it on coloured or chemically treated hair?"],
    ["delete my account", "How do I delete my account?"],
    ["what is kashayam", "What is the KASHAYAM process?"],
  ])("%s", (question, expected) => {
    const r = ask(question);
    expect([r.kind, r.faq?.question]).toEqual(["answer", expected]);
  });

  it.each(["is it safe during pregnancy", "does it cure dandruff", "can my 5 year old use this", "what is the capital of France", "asdfgh", "any side effects?", "do you ship to Dubai"])("doesn’t guess: %s", (q) => expect(ask(q).kind).toBe("unknown"));

  it("recognises people, orders and small talk", () => {
    expect(ask("I want to talk to a human").kind).toBe("human");
    expect(ask("give me your support number").kind).toBe("human");
    expect(ask("where is my order").kind).toBe("track");
    expect(ask("my parcel has not arrived").kind).toBe("track");
    expect(ask("status of mm261004-7kq2x")).toMatchObject({ kind: "track", orderNumber: "MM261004-7KQ2X" });
    expect(ask("hello!").kind).toBe("greeting");
    expect(ask("thank you").kind).toBe("thanks");
    expect(answerQuestion("cod?", []).kind).toBe("unknown");
  });
});
