import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { MessageCircle, Phone, Send } from "lucide-react";
import { useQuery } from "../../lib/query";
import { answerQuestion } from "../../lib/faqBot";
import { CONTACT } from "../../data/site";
import { FAQ_TOPICS } from "../../data/content";
import { buttonVariants } from "../ui/button-variants";
import { cn } from "../../lib/cn";

const MAX = 300;
const STARTERS = 4;

// Phone, WhatsApp and live chat: the way out of the assistant, always one tap away.
export function SupportLine({ onLiveChat, liveLabel = "Chat with our team" }) {
  const link = "inline-flex min-h-11 grow items-center whitespace-nowrap justify-center gap-1.5 rounded-md border border-sand-400 bg-white px-2 text-xs font-semibold text-cocoa-900 hover:border-gold-600";
  return (
    <div role="group" aria-label="Support line" className="flex flex-wrap gap-2">
      {onLiveChat && (
        <button type="button" onClick={onLiveChat} className={cn(buttonVariants({ variant: "brown", size: "sm" }), "w-full")}>
          <MessageCircle className="h-4 w-4" aria-hidden="true" /> {liveLabel}
        </button>
      )}
      <a href={`tel:${CONTACT.phone}`} className={link}>
        <Phone className="h-4 w-4" aria-hidden="true" /> Call {CONTACT.phoneDisplay}
      </a>
      <a href={`https://wa.me/${CONTACT.whatsapp}`} target="_blank" rel="noopener noreferrer" className={link}>
        WhatsApp
      </a>
    </div>
  );
}

function Chips({ faqs, onPick, label }) {
  if (!faqs.length) return null;
  return (
    <ul aria-label={label} className="mt-2 flex flex-wrap gap-2">
      {faqs.map((f) => (
        <li key={f.id}>
          <button type="button" onClick={() => onPick(f)} className="rounded-2xl border border-gold-600/50 bg-white px-3 py-1.5 text-left text-xs font-medium text-gold-700 hover:bg-gold-50">
            {f.question}
          </button>
        </li>
      ))}
    </ul>
  );
}

function BotReply({ reply, signedIn, onPick, onLiveChat }) {
  const trackTo = signedIn ? (reply.orderNumber ? `/account/orders/${reply.orderNumber}` : "/account/orders") : "/track-order";
  const text = {
    greeting: "Namaste! Ask me about our therapies, orders, payments or returns.",
    thanks: "Happy to help! Ask me anything else, or reach our team below.",
    human: "Of course. Reach our team here, 9 am – 7 pm:",
    track: signedIn ? "You can follow every step of your order here:" : "Enter your order number and email to see where your order is:",
    answer: reply.faq?.answer,
    topic: "Here’s what I can answer. Tap a question:",
    unknown: "I don’t have an answer to that one. Our team can help:",
  }[reply.kind];
  return (
    <li className="flex max-w-[90%] flex-col items-start self-start">
      <span className="px-1 text-[11px] text-ink-500">Manushyam assistant</span>
      <div className="rounded-2xl rounded-bl-sm border border-sand-400 bg-white px-3.5 py-2 text-sm text-cocoa-900">
        <p className="whitespace-pre-wrap break-words">{text}</p>
        {reply.kind === "track" && (
          <Link to={trackTo} className="mt-1 inline-block font-semibold text-gold-700">
            {signedIn ? "View my orders" : "Track my order"}
          </Link>
        )}
      </div>
      {(reply.kind === "human" || reply.kind === "unknown") && (
        <div className="mt-2 w-full">
          <SupportLine onLiveChat={onLiveChat} />
        </div>
      )}
      {reply.related.length > 0 && reply.kind !== "topic" && <p className="mt-2 px-1 text-xs text-ink-500">{reply.kind === "unknown" ? "Or did you mean:" : "Related:"}</p>}
      <Chips faqs={reply.related} onPick={onPick} label="Related questions" />
    </li>
  );
}

// Answers from the published FAQs. Questions stay in the browser; handing over passes the last one to live chat.
export function FaqAssistant({ log, setLog, signedIn, onLiveChat }) {
  const { data, error, isLoading } = useQuery("/api/faqs");
  const faqs = data?.faqs ?? [];
  const [draft, setDraft] = useState("");
  const list = useRef(null);

  useEffect(() => {
    list.current?.scrollTo?.({ top: list.current.scrollHeight });
  }, [log.length]);

  const add = (question, reply) => setLog((l) => [...l, { question, reply }]);
  const pick = (faq) => add(faq.question, { kind: "answer", faq, related: [] });
  const topics = FAQ_TOPICS.map(([id, label]) => ({ id, question: label, faqs: faqs.filter((f) => f.topic === id) })).filter((t) => t.faqs.length);
  const browse = (t) => add(t.question, { kind: "topic", related: t.faqs });
  // One popular question per topic to start with.
  const starters = [...new Map([...faqs].reverse().map((f) => [f.topic, f])).values()].slice(0, STARTERS);

  return (
    <>
      <ol ref={list} aria-label="Assistant" aria-live="polite" className="flex flex-1 flex-col gap-3 overflow-y-auto px-4 py-4">
        <li className="self-start">
          <p className="font-serif text-lg text-cocoa-900">Namaste! How can we help?</p>
          <p className="text-sm text-ink-500">I’m an automated assistant. I answer common questions, and can pass you to our team any time.</p>
          {error && <p className="mt-2 text-sm text-danger-600">I can’t load the answers right now. Please reach our team below.</p>}
          {isLoading ? <p className="mt-2 text-sm text-ink-500">Loading…</p> : <Chips faqs={starters} onPick={pick} label="Common questions" />}
          {topics.length > 0 && <p className="mt-4 text-sm text-ink-500">Or browse all {faqs.length} questions by topic:</p>}
          <Chips faqs={topics} onPick={browse} label="Topics" />
        </li>
        {log.map((turn, i) => [
          <li key={`q${i}`} className="max-w-[85%] self-end whitespace-pre-wrap break-words rounded-2xl rounded-br-sm bg-brown-700 px-3.5 py-2 text-sm text-white">
            {turn.question}
          </li>,
          <BotReply key={`a${i}`} reply={turn.reply} signedIn={signedIn} onPick={pick} onLiveChat={() => onLiveChat(turn.reply.kind === "unknown" ? turn.question : "")} />,
        ])}
      </ol>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const question = draft.trim();
          if (!question || isLoading) return;
          add(question, answerQuestion(question, faqs));
          setDraft("");
        }}
        className="flex items-center gap-2 border-t border-sand-400 p-3"
      >
        <label htmlFor="assistant-input" className="sr-only">
          Ask a question
        </label>
        <input id="assistant-input" value={draft} maxLength={MAX} autoComplete="off" placeholder="Ask a question…" onChange={(e) => setDraft(e.target.value)} className="h-11 min-w-0 flex-1 rounded-md border border-sand-400 bg-white px-3 text-sm text-cocoa-900 focus:border-gold-600 focus:outline-none" />
        <button type="submit" aria-label="Ask" disabled={!draft.trim() || isLoading} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md bg-brown-700 text-white disabled:opacity-45">
          <Send className="h-4 w-4" aria-hidden="true" />
        </button>
      </form>
      <button type="button" onClick={() => onLiveChat("")} className="border-t border-sand-400 bg-cream-200 px-4 py-2.5 text-sm font-semibold text-gold-700">
        Talk to our team
      </button>
    </>
  );
}
