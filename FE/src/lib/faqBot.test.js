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
    ["is shipping free?", "How much is shipping?"],
    ["shipping charges", "How much is shipping?"],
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
    ["how to use the oil", "How do I use the hair oil?"],
    ["how to apply", "How do I use the hair oil?"],
    ["how often to use", "How often should I use it?"],
    ["can I keep it overnight", "Can I leave the oil on overnight?"],
    ["what ingredients are in it", "What are the ingredients?"],
    ["is it sulfate free", "Does it contain parabens, sulfates or silicones?"],
    ["do you ship to Dubai", "Do you ship outside India?"],
    ["international delivery", "Do you ship outside India?"],
    ["do you deliver to my pincode", "Do you deliver to my PIN code?"],
    ["change delivery address", "Can I change my delivery address after ordering?"],
    ["cod charges", "Is there an extra charge for Cash on Delivery?"],
    ["payment failed money deducted", "My payment failed but money was deducted. What now?"],
    ["is online payment secure", "Is online payment safe?"],
    ["how to apply coupon", "How do I use a coupon code?"],
    ["promo code", "How do I use a coupon code?"],
    ["download invoice", "How do I download my invoice?"],
    ["can I return opened bottle", "Can I return an opened product?"],
    ["got the wrong item", "What if I receive the wrong item?"],
    ["cancel after shipping", "Can I cancel after my order has shipped?"],
    ["forgot password", "I forgot my password. What should I do?"],
    ["otp not received", "I didn’t receive my sign-in code"],
    ["change my phone number", "How do I change my email or mobile number?"],
    ["how to write a review", "How do I write a review?"],
    ["unsubscribe", "How do I unsubscribe from your emails?"],
    ["when will my order ship", "When will my order ship?"],
    ["what is the price", "How much do your products cost?"],
    ["what is in the combo", "What is included in each therapy and combo?"],
    ["bulk order", "How many can I buy in one order?"],
    ["do I need to register", "Do I need to register to order?"],
    ["do I need an account", "Do I need to register to order?"],
    ["can I order without an account", "Do I need to register to order?"],
    ["is this a medicine", "Is this a medicine?"],
  ])("%s", (question, expected) => {
    const r = ask(question);
    expect([r.kind, r.faq?.question]).toEqual(["answer", expected]);
  });

  it.each(["is it safe during pregnancy", "can pregnant women use the oil", "is it safe for kids", "can I use it while breastfeeding", "side effects of the oil", "will it regrow hair on a bald head", "does it cure dandruff", "can my 5 year old use this", "what is the capital of France", "asdfgh", "any side effects?"])("doesn’t guess: %s", (q) => expect(ask(q).kind).toBe("unknown"));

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
