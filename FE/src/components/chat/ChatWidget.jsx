import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import { MessageCircle, X, Send } from "lucide-react";
import { useAuth } from "../../auth/context";
import { FaqAssistant, SupportLine } from "./FaqAssistant";
import { useSupportChat } from "./useSupportChat";
import { OPEN_CHAT_EVENT } from "../../lib/chat";
import { buttonVariants } from "../ui/button-variants";
import { cn } from "../../lib/cn";
import { ContactDock } from "../layout/ContactDock";
import { TAB_BAR_OFFSET, dockItem, dockLabel } from "../../lib/dock";

const MAX = 2000;
const time = (iso) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });

function StatusLine({ chat, connected }) {
  if (!chat) return <span>We usually reply within a few minutes</span>;
  if (chat.status === "pending") return <span>Waiting for the next available team member…</span>;
  if (chat.status === "active") return <span>{chat.agent ? `Chatting with ${chat.agent.name}` : "Connected"}{connected ? "" : " · reconnecting…"}</span>;
  return <span>This conversation is closed</span>;
}

function Message({ m }) {
  if (m.senderRole === "system") {
    return (
      <li className="mx-auto max-w-[90%] text-center text-xs text-ink-500" role="note">
        {m.body}
      </li>
    );
  }
  const mine = m.senderRole === "customer";
  return (
    <li className={cn("flex max-w-[85%] flex-col gap-0.5", mine ? "items-end self-end" : "items-start self-start")}>
      {!mine && <span className="px-1 text-[11px] text-ink-500">{m.senderName ?? "Manushyam"}</span>}
      <span className={cn("whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2 text-sm", mine ? "rounded-br-sm bg-brown-700 text-white" : "rounded-bl-sm border border-sand-400 bg-white text-cocoa-900", m.pending && "opacity-70")}>
        {m.body}
      </span>
      <span className={cn("px-1 text-[10px]", m.failed ? "text-danger-600" : "text-ink-500")}>{m.failed ? "Not sent" : m.pending ? "Sending…" : time(m.createdAt)}</span>
    </li>
  );
}

function Conversation({ open, orderNumber, support, initialDraft = "" }) {
  const { ready, chat, messages, agentTyping, error, connected, send, close, reopen, startNew, notifyTyping } = support;
  const [draft, setDraft] = useState(initialDraft);
  const [confirmClose, setConfirmClose] = useState(false);
  const list = useRef(null);

  // Keep the newest message in view.
  useEffect(() => {
    list.current?.scrollTo?.({ top: list.current.scrollHeight });
  }, [messages.length, agentTyping, open]);

  // Warn before leaving the page with an unsent message.
  useEffect(() => {
    if (!draft.trim()) return undefined;
    const warn = (e) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [draft]);

  async function submit(e) {
    e?.preventDefault();
    const text = draft;
    if (!text.trim()) return;
    setDraft("");
    const ok = await send(text, { orderNumber });
    if (!ok) setDraft(text);
  }

  const closed = chat?.status === "closed";
  return (
    <>
      <div className="flex items-center justify-between gap-2 border-b border-sand-400 bg-cream-200 px-4 py-2 text-xs text-ink-700" role="status">
        <StatusLine chat={chat} connected={connected} />
        {chat && !closed && (
          <button type="button" onClick={() => setConfirmClose(true)} className="font-semibold text-gold-700">
            End chat
          </button>
        )}
      </div>
      {confirmClose && (
        <div className="flex items-center justify-between gap-2 border-b border-sand-400 bg-gold-50 px-4 py-2 text-sm">
          <span>End this conversation?</span>
          <span className="flex gap-3">
            <button
              type="button"
              className="font-semibold text-danger-600"
              onClick={() => {
                setConfirmClose(false);
                close();
              }}
            >
              End
            </button>
            <button type="button" className="font-semibold text-gold-700" onClick={() => setConfirmClose(false)}>
              Keep chatting
            </button>
          </span>
        </div>
      )}
      <ol ref={list} aria-label="Messages" aria-live="polite" className="flex flex-1 flex-col gap-3 overflow-y-auto px-4 py-4">
        {!ready ? (
          <li className="text-center text-sm text-ink-500">Loading…</li>
        ) : !chat && messages.length === 0 ? (
          <li className="flex flex-col items-center gap-2 py-6 text-center text-sm">
            <span className="font-serif text-lg text-cocoa-900">Namaste! How can we help?</span>
            <span className="text-ink-500">Ask about your order, our therapies or your hair-care routine. A team member will join you shortly.</span>
            {orderNumber && <span className="rounded-full bg-cream-200 px-3 py-1 text-xs text-cocoa-900">About order {orderNumber}</span>}
          </li>
        ) : (
          messages.map((m) => <Message key={m.id} m={m} />)
        )}
        {agentTyping && <li className="self-start text-xs text-ink-500">{chat?.agent?.name ?? "Support"} is typing…</li>}
      </ol>
      {error && (
        <p role="alert" className="border-t border-sand-400 bg-danger-50 px-4 py-2 text-xs text-danger-600">
          {error}
        </p>
      )}
      {closed ? (
        <div className="flex gap-2 border-t border-sand-400 p-3">
          <button type="button" onClick={reopen} className={cn(buttonVariants({ variant: "brown", size: "sm" }), "flex-1")}>
            Reopen conversation
          </button>
          <button type="button" onClick={startNew} className={cn(buttonVariants({ variant: "outline", size: "sm" }), "flex-1")}>
            New conversation
          </button>
        </div>
      ) : (
        <form onSubmit={submit} className="flex items-end gap-2 border-t border-sand-400 p-3">
          <label htmlFor="chat-input" className="sr-only">
            Type your message
          </label>
          <textarea
            id="chat-input"
            rows={1}
            maxLength={MAX}
            value={draft}
            placeholder="Type your message…"
            onChange={(e) => {
              setDraft(e.target.value);
              notifyTyping();
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
            className="max-h-28 min-h-11 flex-1 resize-none rounded-md border border-sand-400 bg-white px-3 py-2.5 text-sm text-cocoa-900 focus:border-gold-600 focus:outline-none"
          />
          <button type="submit" aria-label="Send message" disabled={!draft.trim()} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md bg-brown-700 text-white disabled:opacity-45">
            <Send className="h-4 w-4" aria-hidden="true" />
          </button>
        </form>
      )}
      {draft.length > MAX - 200 && <p className="px-3 pb-2 text-right text-[11px] text-ink-500">{MAX - draft.length} characters left</p>}
    </>
  );
}

// Floating support for customers (staff use the support desk): the FAQ assistant first, then live chat,
// phone or WhatsApp. "Chat with support" links and ?chat=open go straight to the team.
export function ChatWidget() {
  const { status, user } = useAuth();
  const location = useLocation();
  const [params] = useSearchParams();
  const [open, setOpen] = useState(() => params.get("chat") === "open");
  const [orderNumber, setOrderNumber] = useState(null);
  const [view, setView] = useState(() => (params.get("chat") === "open" ? "team" : "assistant"));
  const [log, setLog] = useState([]);
  const [draft, setDraft] = useState("");
  const customer = status === "authenticated" && user.role === "customer";

  useEffect(() => {
    const onOpen = (e) => {
      setOrderNumber(e.detail?.orderNumber ?? null);
      setView("team");
      setOpen(true);
    };
    window.addEventListener(OPEN_CHAT_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_CHAT_EVENT, onOpen);
  }, []);

  // Staff see the same chat tab (the FAQ assistant); live chats are answered from the Support desk.
  const staff = status === "authenticated" && user.role !== "customer";

  const toTeam = (question) => {
    setDraft(question);
    setView("team");
  };
  const toAssistant = () => setView("assistant");
  const assistant = <FaqAssistant log={log} setLog={setLog} signedIn={customer} onLiveChat={toTeam} />;
  const panelProps = { open, onClose: () => setOpen(false), onToggle: () => setOpen((o) => !o) };
  return customer ? (
    <CustomerChat {...panelProps} orderNumber={orderNumber} view={view} assistant={assistant} draft={draft} onAssistant={toAssistant} />
  ) : (
    <Shell {...panelProps}>
      {view === "assistant" ? (
        assistant
      ) : (
        <>
          <BackToAssistant onClick={toAssistant} />
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
            <p className="font-serif text-xl text-cocoa-900">Chat with our team</p>
            {staff ? (
              <>
                <p className="text-sm">You’re signed in as staff. Customer chats are answered from the Support desk.</p>
                <Link to="/admin/support" className={buttonVariants({ variant: "brown", size: "sm" })}>
                  Open the Support desk
                </Link>
              </>
            ) : (
              <>
                <p className="text-sm">Sign in so we can see your orders and keep your conversation history.</p>
                <Link to={`/login?next=${encodeURIComponent(`${location.pathname}?chat=open`)}`} className={buttonVariants({ variant: "brown", size: "sm" })}>
                  Sign in to chat
                </Link>
              </>
            )}
            <div className="mt-2 w-full">
              <SupportLine />
            </div>
          </div>
        </>
      )}
    </Shell>
  );
}

function BackToAssistant({ onClick }) {
  return (
    <button type="button" onClick={onClick} className="border-b border-sand-400 bg-cream-200 px-4 py-2 text-left text-xs font-semibold text-gold-700">
      ← Ask the assistant
    </button>
  );
}

// Signed-in customer: one conversation state shared by the launcher badge and the panel.
function CustomerChat({ open, onClose, onToggle, orderNumber, view, assistant, draft, onAssistant }) {
  const support = useSupportChat({ enabled: true, open });
  const { markRead, unread, chat } = support;
  // A conversation that is already going on is what the customer wants to see.
  const ongoing = chat?.status === "pending" || chat?.status === "active";
  // Stay with it once it has been shown, so a chat that ends still offers "Reopen conversation".
  const [withTeam, setWithTeam] = useState(false);
  if ((ongoing || unread > 0) && !withTeam) setWithTeam(true);
  const showAssistant = view === "assistant" && !withTeam;
  const backToAssistant = () => {
    setWithTeam(false);
    onAssistant();
  };
  // Anything shown while the panel was open has been seen.
  const close = () => {
    markRead();
    onClose();
  };
  const toggle = () => {
    markRead();
    onToggle();
  };
  return (
    <Shell open={open} onClose={close} onToggle={toggle} badge={open ? 0 : unread}>
      {showAssistant ? (
        assistant
      ) : (
        <>
          {!ongoing && <BackToAssistant onClick={backToAssistant} />}
          <Conversation open={open} orderNumber={orderNumber} support={support} initialDraft={draft} />
        </>
      )}
    </Shell>
  );
}

// Launcher (in the contact dock) + panel frame.
function Shell({ open, onClose, onToggle, badge = 0, children }) {
  return (
    <>
      <ContactDock>
        <button
          type="button"
          aria-label={open ? "Close support chat" : `Chat with Manushyam support${badge ? `, ${badge} new` : ""}`}
          aria-expanded={open}
          aria-controls="support-chat"
          onClick={onToggle}
          className={dockItem("chat")}
        >
          {open ? <X className="h-6 w-6" aria-hidden="true" /> : <MessageCircle className="h-6 w-6" strokeWidth={1.8} aria-hidden="true" />}
          {badge > 0 && (
            <span className="absolute -left-1.5 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-danger-600 px-1 text-[11px] font-semibold text-white ring-2 ring-cream-50" aria-hidden="true">
              {badge}
            </span>
          )}
          <span className={dockLabel}>{open ? "Close" : "Chat"}</span>
        </button>
      </ContactDock>
      {open && (
        <section
          id="support-chat"
          role="dialog"
          aria-label="Manushyam support chat"
          style={{ "--dock": TAB_BAR_OFFSET }}
          className="fixed inset-x-0 bottom-[var(--dock)] z-50 flex h-[calc(85vh-var(--dock))] flex-col overflow-hidden rounded-t-xl border border-sand-400 bg-cream-50 shadow-xl md:inset-x-auto md:bottom-8 md:right-16 md:h-[540px] md:max-h-[calc(100vh-64px)] md:w-[380px] md:rounded-xl"
          onKeyDown={(e) => e.key === "Escape" && onClose()}
        >
          <header className="flex items-center justify-between bg-brown-700 px-4 py-3 text-white">
            <div>
              <h2 className="font-serif text-lg text-white">Manushyam Support</h2>
              <p className="text-xs text-white/80">Ayurvedic hair-care help, 9 am – 7 pm</p>
            </div>
            <button type="button" aria-label="Close support chat" onClick={onClose} className="flex h-10 w-10 items-center justify-center rounded-full hover:bg-white/10">
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </header>
          {children}
        </section>
      )}
    </>
  );
}
