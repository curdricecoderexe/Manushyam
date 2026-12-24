import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { motion } from "motion/react";
import { ArrowLeft, Check, CircleCheckBig, Clock3, Lock, MessageCircle, MessagesSquare, Package, PanelRight, Search, SendHorizontal } from "lucide-react";
import { Seo } from "../../components/Seo";
import { Dialog } from "../../components/ui/Dialog";
import { ChatCustomerPanel } from "../../components/admin/ChatCustomerPanel";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useAuth } from "../../auth/context";
import { useRealtime, useSocketEvent } from "../../realtime/context";
import { api } from "../../lib/api";
import { newClientId } from "../../lib/chat";
import { cn } from "../../lib/cn";

const LABEL = { pending: "Waiting", active: "Active", closed: "Closed" };
const STATUS_DOT = { pending: "bg-amber-500", active: "bg-[#25d366]", closed: "bg-ink-500/50" };

// WhatsApp-style palette, scoped to this screen.
const WA = {
  accent: "bg-[#00a884] hover:bg-[#008f6f]",
  bar: "bg-[#f0f2f5]",
  out: "bg-[#d9fdd3]",
};
const AVATAR_TONES = ["bg-[#dfe5e7] text-[#54656f]", "bg-[#fde2c8] text-[#9a4f12]", "bg-[#d5ecf9] text-[#1b6a96]", "bg-[#e1f3d8] text-[#2e7d32]", "bg-[#f3dbe8] text-[#9c2b62]", "bg-[#ece2fb] text-[#5b37a8]"];
const toneFor = (name = "") => AVATAR_TONES[[...name].reduce((a, ch) => a + ch.charCodeAt(0), 0) % AVATAR_TONES.length];
const initials = (name = "Customer") =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join("");

function Avatar({ name, size = "md" }) {
  return (
    <span className={cn("flex shrink-0 items-center justify-center rounded-full font-semibold", size === "lg" ? "h-12 w-12 text-sm" : "h-10 w-10 text-[13px]", toneFor(name))} aria-hidden="true">
      {initials(name)}
    </span>
  );
}

const sameDay = (a, b) => a.toDateString() === b.toDateString();
function dayLabel(iso) {
  const d = new Date(iso);
  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(d, now)) return "Today";
  if (sameDay(d, yesterday)) return "Yesterday";
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "long", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}
const clock = (iso) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
// List timestamps: time today, "Yesterday", weekday this week, else the date.
function listTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  const now = new Date();
  const days = Math.floor((new Date(now.toDateString()) - new Date(d.toDateString())) / 86400000);
  if (days === 0) return clock(iso);
  if (days === 1) return "Yesterday";
  if (days < 7) return d.toLocaleDateString("en-IN", { weekday: "short" });
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "2-digit", year: "2-digit" });
}

function useDeskLists(isAdmin) {
  const [lists, setLists] = useState({ queue: [], mine: [], all: [], loaded: false });
  const [error, setError] = useState("");
  const fetchAll = useCallback(
    () =>
      Promise.all([api("/api/chat/staff/queue"), api("/api/chat/staff/active"), isAdmin ? api("/api/chat/admin/all") : Promise.resolve({ chats: [] })]).then(([q, m, a]) => ({
        queue: q.chats,
        mine: m.chats,
        all: a.chats,
        loaded: true,
      })),
    [isAdmin]
  );
  const reload = useCallback(
    () =>
      fetchAll()
        .then(setLists)
        .catch((err) => setError(err.message)),
    [fetchAll]
  );
  useEffect(() => {
    let cancelled = false;
    fetchAll()
      .then((l) => !cancelled && setLists(l))
      .catch((err) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [fetchAll]);
  return { lists, setLists, error, reload };
}

function ChatList({ chats, selectedId, onSelect, empty }) {
  if (!chats.length)
    return (
      <div className="flex flex-col items-center gap-3 px-8 py-14 text-center">
        <span className="flex h-14 w-14 items-center justify-center rounded-full bg-[#f0f2f5] text-[#54656f]">
          <MessageCircle className="h-6 w-6" aria-hidden="true" />
        </span>
        <p className="text-sm text-[#667781]">{empty}</p>
      </div>
    );
  return (
    <ul>
      {chats.map((c) => {
        const name = c.customer?.name ?? "Customer";
        const active = c.id === selectedId;
        return (
          <li key={c.id}>
            <button type="button" onClick={() => onSelect(c.id)} aria-current={active ? "true" : undefined} className={cn("group flex w-full items-center gap-3 pl-3 text-left transition-colors", active ? "bg-[#f0f2f5]" : "hover:bg-[#f5f6f6]")}>
              <span className="relative">
                <Avatar name={name} size="lg" />
                <span className={cn("absolute bottom-0 right-0 h-3 w-3 rounded-full ring-2 ring-white", STATUS_DOT[c.status])} title={LABEL[c.status]} />
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5 border-b border-[#e9edef] py-3 pr-3 group-last:border-transparent">
                <span className="flex items-baseline justify-between gap-2">
                  <span className="truncate text-[15px] text-[#111b21]">{name}</span>
                  <span className={cn("shrink-0 text-xs", c.unread > 0 ? "font-medium text-[#00a884]" : "text-[#667781]")}>{listTime(c.lastMessageAt)}</span>
                </span>
                <span className="flex items-center justify-between gap-2">
                  <span className="truncate text-[13px] text-[#667781]">
                    {c.orderNumber && <span className="mr-1 font-medium text-[#54656f]">#{c.orderNumber} ·</span>}
                    {c.lastMessagePreview || "No messages yet"}
                  </span>
                  {c.unread > 0 ? (
                    <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-[#25d366] px-1.5 text-[11px] font-semibold text-white">
                      {c.unread}
                      <span className="sr-only"> unread</span>
                    </span>
                  ) : (
                    c.status === "pending" && <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-800">Waiting</span>
                  )}
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function Thread({ chatId, me, onChanged, onBack, customerOpen, onToggleCustomer }) {
  const { socket, connected } = useRealtime();
  const [chat, setChat] = useState(null);
  const [messages, setMessages] = useState([]);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [customerTyping, setCustomerTyping] = useState(false);
  const list = useRef(null);
  const typingTimer = useRef(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([api(`/api/chat/${chatId}`), api(`/api/chat/${chatId}/messages`)])
      .then(([c, h]) => {
        if (cancelled) return;
        setChat(c.chat);
        setMessages(h.messages);
        setError("");
      })
      .catch((err) => !cancelled && setError(err.message));
    api(`/api/chat/${chatId}/read`, { method: "POST" }).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [chatId]);

  useEffect(() => {
    if (!socket) return undefined;
    const join = () => socket.emit("chat:join", { chatId }, () => {});
    if (connected) join();
    socket.on("connect", join);
    return () => {
      socket.off("connect", join);
      socket.emit("chat:leave", { chatId }, () => {});
    };
  }, [socket, connected, chatId]);

  useEffect(() => {
    list.current?.scrollTo?.({ top: list.current.scrollHeight });
  }, [messages.length, customerTyping]);

  const onMessage = useCallback(
    (m) => {
      if (m.chatId !== chatId) return;
      setMessages((l) => (l.some((x) => x.id === m.id || (m.clientId && x.clientId === m.clientId)) ? l.map((x) => (x.clientId && x.clientId === m.clientId ? m : x)) : [...l, m]));
      if (m.senderRole === "customer") {
        setCustomerTyping(false);
        socket?.emit("chat:read", { chatId }, () => {});
      }
    },
    [chatId, socket]
  );
  useSocketEvent("chat:message", onMessage);
  const onUpdated = useCallback((c) => c.id === chatId && setChat((cur) => ({ ...cur, ...c })), [chatId]);
  useSocketEvent("chat:staff-updated", onUpdated);
  const onTyping = useCallback(
    (t) => {
      if (t.chatId !== chatId || t.role !== "customer") return;
      setCustomerTyping(true);
      clearTimeout(typingTimer.current);
      typingTimer.current = setTimeout(() => setCustomerTyping(false), 3000);
    },
    [chatId]
  );
  useSocketEvent("chat:typing", onTyping);
  useEffect(() => () => clearTimeout(typingTimer.current), []);

  async function act(path) {
    setError("");
    try {
      const { chat: c } = await api(`/api/chat/${chatId}/${path}`, { method: "POST" });
      setChat(c);
      const h = await api(`/api/chat/${chatId}/messages`);
      setMessages(h.messages);
      onChanged();
    } catch (err) {
      setError(err.message);
      onChanged();
    }
  }

  async function send(e) {
    e?.preventDefault();
    const body = draft.trim();
    if (!body) return;
    setDraft("");
    setError("");
    const clientId = newClientId();
    setMessages((l) => [...l, { id: clientId, clientId, chatId, senderRole: me.role, senderName: "You", body, createdAt: new Date().toISOString(), pending: true }]);
    try {
      const ack = socket && connected ? await new Promise((resolve) => socket.emit("chat:send", { chatId, body, clientId }, resolve)) : { ok: true, ...(await api(`/api/chat/${chatId}/messages`, { method: "POST", body: { body, clientId } })) };
      if (!ack.ok) throw new Error(ack.error?.message ?? "Message not sent");
      setMessages((l) => l.map((m) => (m.clientId === clientId ? ack.message : m)));
    } catch (err) {
      setMessages((l) => l.filter((m) => m.clientId !== clientId));
      setDraft(body);
      setError(err.message);
    }
  }

  if (error && !chat) return <p className="p-6 text-danger-600">{error}</p>;
  if (!chat) return <div className="h-full bg-[#efeae2]" aria-busy="true" />;
  const mineActive = chat.status === "active" && (chat.assignedToId === me.id || me.role === "admin");
  const name = chat.customer?.name ?? "Customer";
  const subtitle = customerTyping ? "typing…" : [LABEL[chat.status] + (chat.agent && chat.status === "active" ? ` · with ${chat.assignedToId === me.id ? "you" : chat.agent.name}` : ""), chat.customer?.phone && `+91 ${chat.customer.phone}`].filter(Boolean).join(" · ");

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className={cn("flex h-[60px] shrink-0 items-center gap-3 border-b border-[#e9edef] px-3 sm:px-4", WA.bar)}>
        <button type="button" onClick={onBack} aria-label="Back to conversations" className="-ml-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[#54656f] hover:bg-black/5 md:hidden">
          <ArrowLeft className="h-5 w-5" aria-hidden="true" />
        </button>
        <button type="button" onClick={chat.customer ? onToggleCustomer : undefined} className="flex min-w-0 flex-1 items-center gap-3 text-left" aria-label={chat.customer ? `${name} — customer details` : name}>
          <Avatar name={name} />
          <span className="min-w-0">
            <span className="block truncate text-[15px] font-medium text-[#111b21]">{name}</span>
            <span className={cn("block truncate text-xs", customerTyping ? "text-[#00a884]" : "text-[#667781]")}>{subtitle}</span>
          </span>
        </button>
        <div className="flex shrink-0 items-center gap-1.5">
          {chat.orderNumber && (
            <Link to={`/admin/orders?q=${chat.orderNumber}`} className="hidden items-center gap-1.5 rounded-full bg-white px-3 py-1.5 text-xs font-medium text-[#111b21] ring-1 ring-[#e9edef] hover:bg-[#f5f6f6] sm:flex">
              <Package className="h-3.5 w-3.5 text-[#54656f]" aria-hidden="true" />#{chat.orderNumber}
            </Link>
          )}
          {chat.status === "pending" && (
            <button type="button" onClick={() => act("accept")} className={cn("flex h-9 items-center gap-1.5 rounded-full px-4 text-sm font-medium text-white transition", WA.accent)}>
              <Check className="h-4 w-4" aria-hidden="true" /> Accept
            </button>
          )}
          {mineActive && (
            <button type="button" onClick={() => act("close")} className="flex h-9 items-center gap-1.5 rounded-full px-3 text-sm font-medium text-[#54656f] ring-1 ring-[#d1d7db] transition hover:bg-white">
              <CircleCheckBig className="h-4 w-4" aria-hidden="true" /> <span className="hidden sm:inline">Resolve</span>
            </button>
          )}
          {chat.customer && (
            <button type="button" onClick={onToggleCustomer} aria-pressed={customerOpen} aria-label="Customer details" title="Customer details" className={cn("flex h-9 w-9 items-center justify-center rounded-full text-[#54656f] transition hover:bg-black/5", customerOpen && "bg-black/[.07]")}>
              <PanelRight className="h-[18px] w-[18px]" aria-hidden="true" />
            </button>
          )}
        </div>
      </header>

      <ol ref={list} aria-label="Conversation" aria-live="polite" className="wa-wallpaper flex min-h-0 flex-1 flex-col overflow-y-auto px-[4%] py-4 sm:px-[6%]">
        {messages.map((m, i) => {
          const prev = messages[i - 1];
          const newDay = !prev || !sameDay(new Date(prev.createdAt), new Date(m.createdAt));
          const outgoing = m.senderRole !== "customer";
          const firstOfGroup = newDay || !prev || prev.senderRole === "system" || (prev.senderRole === "customer") !== !outgoing || prev.senderId !== m.senderId;
          const day = newDay && (
            <li key={`d-${m.id}`} className="sticky top-0 z-[1] my-2 self-center rounded-lg bg-white/95 px-3 py-1 text-[12px] text-[#54656f] shadow-[0_1px_0.5px_rgba(11,20,26,.13)]">
              {dayLabel(m.createdAt)}
            </li>
          );
          if (m.senderRole === "system")
            return [
              day,
              <li key={m.id} className="my-1.5 max-w-[85%] self-center rounded-lg bg-[#fff5c4] px-3 py-1.5 text-center text-[12px] text-[#54656f] shadow-[0_1px_0.5px_rgba(11,20,26,.13)]">
                {m.body}
              </li>,
            ];
          const showName = firstOfGroup && outgoing && m.senderId !== me.id && m.senderName;
          return [
            day,
            <motion.li key={m.id} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.18 }} className={cn("flex", outgoing ? "justify-end" : "justify-start", firstOfGroup ? "mt-2.5" : "mt-0.5")}>
              <div
                className={cn(
                  "relative max-w-[85%] rounded-lg px-2.5 pb-1.5 pt-1.5 text-[14.2px] leading-[19px] text-[#111b21] shadow-[0_1px_0.5px_rgba(11,20,26,.13)] sm:max-w-[65%]",
                  outgoing ? WA.out : "bg-white",
                  firstOfGroup && (outgoing ? "rounded-tr-none" : "rounded-tl-none"),
                  m.pending && "opacity-80"
                )}
              >
                {firstOfGroup && (
                  <svg viewBox="0 0 8 13" className={cn("absolute top-0 h-[13px] w-2", outgoing ? "-right-2 text-[#d9fdd3]" : "-left-2 -scale-x-100 text-white")} aria-hidden="true">
                    <path fill="currentColor" d="M0 0h8L1.5 9.2C.9 10 0 9.6 0 8.6z" />
                  </svg>
                )}
                {showName && <span className="block pb-0.5 text-[12.5px] font-medium text-[#06cf9c]">{m.senderName}</span>}
                <span className="whitespace-pre-wrap break-words">{m.body}</span>
                <span className="float-right ml-2 mt-1.5 flex translate-y-1 items-center gap-1 text-[11px] leading-none text-[#667781]">
                  {clock(m.createdAt)}
                  {outgoing && (m.pending ? <Clock3 className="h-3 w-3" aria-label="Sending" /> : <Check className="h-3.5 w-3.5" aria-label="Sent" />)}
                </span>
              </div>
            </motion.li>,
          ];
        })}
        {customerTyping && (
          <li className="mt-2.5 flex justify-start">
            <span className="flex items-center gap-1 rounded-lg rounded-tl-none bg-white px-3.5 py-3 shadow-[0_1px_0.5px_rgba(11,20,26,.13)]" aria-label={`${name} is typing`}>
              {[0, 1, 2].map((d) => (
                <span key={d} className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#8696a0]" style={{ animationDelay: `${d * 150}ms` }} />
              ))}
            </span>
          </li>
        )}
      </ol>

      {error && (
        <p role="alert" className="bg-danger-50 px-5 py-2 text-sm text-danger-600">
          {error}
        </p>
      )}
      {mineActive ? (
        <form onSubmit={send} className={cn("flex shrink-0 items-end gap-2 px-3 py-2.5 sm:px-4", WA.bar)}>
          <label htmlFor="desk-reply" className="sr-only">
            Reply
          </label>
          <textarea
            id="desk-reply"
            rows={1}
            maxLength={2000}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              e.target.style.height = "auto";
              e.target.style.height = `${Math.min(e.target.scrollHeight, 140)}px`;
              if (socket && connected) socket.emit("chat:typing", { chatId }, () => {});
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                e.currentTarget.style.height = "auto";
                send();
              }
            }}
            placeholder="Type a message"
            className="max-h-[140px] min-h-[42px] min-w-0 flex-1 resize-none rounded-[21px] border-0 bg-white px-4 py-[11px] text-[15px] leading-5 text-[#111b21] placeholder:text-[#8696a0] focus:outline-none focus:ring-0"
          />
          <button type="submit" aria-label="Send reply" disabled={!draft.trim()} className={cn("flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-full text-white transition active:scale-95 disabled:bg-[#8696a0] disabled:opacity-60", WA.accent)}>
            <SendHorizontal className="h-5 w-5" aria-hidden="true" />
          </button>
        </form>
      ) : (
        <div className={cn("flex shrink-0 items-center justify-center gap-3 px-4 py-3 text-sm text-[#54656f]", WA.bar)}>
          {chat.status === "pending" ? (
            <>
              <span>{name} is waiting for a reply.</span>
              <button type="button" onClick={() => act("accept")} className={cn("rounded-full px-4 py-1.5 font-medium text-white", WA.accent)}>
                Accept chat
              </button>
            </>
          ) : chat.status === "closed" ? (
            <span className="flex items-center gap-2">
              <Lock className="h-3.5 w-3.5" aria-hidden="true" /> This conversation is resolved.
            </span>
          ) : (
            <span>Assigned to {chat.agent?.name ?? "another team member"}.</span>
          )}
        </div>
      )}
    </div>
  );
}

export default function SupportDesk() {
  const { user } = useAuth();
  const isAdmin = user.role === "admin";
  const { lists, setLists, error, reload } = useDeskLists(isAdmin);
  const [tab, setTab] = useState("queue");
  const [selected, setSelected] = useState(null);
  const { connected } = useRealtime();
  // Customer details: a third column on wide screens (open by default), a drawer on smaller ones.
  const wide = useMediaQuery("(min-width: 1280px)");
  const [columnOpen, setColumnOpen] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const select = (id) => {
    setSelected(id);
    setDrawerOpen(false);
  };
  const showColumn = Boolean(selected) && wide && columnOpen;

  useSocketEvent("queue:updated", reload);
  const onUpdated = useCallback(() => reload(), [reload]);
  useSocketEvent("chat:staff-updated", onUpdated);
  // Live previews / unread counts in the lists.
  const onMessage = useCallback(
    (m) =>
      setLists((l) => {
        const bump = (arr) => arr.map((c) => (c.id === m.chatId ? { ...c, lastMessagePreview: m.body.slice(0, 140), lastMessageAt: m.createdAt, unread: m.senderRole === "customer" && c.id !== selected ? c.unread + 1 : c.unread } : c));
        return { ...l, queue: bump(l.queue), mine: bump(l.mine), all: bump(l.all) };
      }),
    [setLists, selected]
  );
  useSocketEvent("chat:message", onMessage);

  const tabs = [
    { id: "queue", label: "Queue", chats: lists.queue, empty: "No one is waiting. New conversations appear here instantly." },
    { id: "mine", label: "My chats", chats: lists.mine, empty: "Accept a conversation from the queue to start helping." },
    ...(isAdmin ? [{ id: "all", label: "All chats", chats: lists.all, empty: "No conversations yet." }] : []),
  ];
  const current = tabs.find((t) => t.id === tab) ?? tabs[0];

  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const visible = needle ? current.chats.filter((c) => [c.customer?.name, c.customer?.email, c.orderNumber, c.lastMessagePreview].some((v) => v && String(v).toLowerCase().includes(needle))) : current.chats;
  const waiting = lists.queue.length;

  return (
    <div className="mx-auto flex h-[calc(100dvh-var(--admin-topbar))] w-full max-w-[1440px] flex-col px-0 py-0 sm:px-6 sm:py-4 lg:px-10 lg:py-6">
      <Seo title="Support desk" noindex />
      {error && (
        <p role="alert" className="mb-3 rounded-md bg-danger-50 px-3.5 py-2.5 text-sm text-danger-600">
          {error}
        </p>
      )}
      <div className={cn("grid min-h-0 flex-1 overflow-hidden bg-white sm:rounded-xl sm:border sm:border-[#e9edef] sm:shadow-[0_6px_18px_-8px_rgba(11,20,26,.18)] md:grid-cols-[340px_1fr] lg:grid-cols-[380px_1fr]", showColumn && "xl:grid-cols-[340px_1fr_380px] 2xl:grid-cols-[400px_1fr_420px]")}>
        <div className={cn("min-h-0 flex-col border-[#e9edef] md:flex md:border-r", selected ? "hidden" : "flex")}>
          <div className={cn("flex h-[60px] shrink-0 items-center justify-between gap-3 px-4", WA.bar)}>
            <div className="flex items-center gap-3">
              <Avatar name={user.name ?? "Me"} />
              <div className="leading-tight">
                <h1 className="font-sans text-[15px] font-semibold text-[#111b21]">Support desk</h1>
                <span className="flex items-center gap-1.5 text-xs text-[#667781]">
                  <span className={cn("h-2 w-2 rounded-full", connected ? "bg-[#25d366]" : "bg-[#8696a0]")} aria-hidden="true" />
                  {connected ? "Online" : "Connecting…"}
                </span>
              </div>
            </div>
            {waiting > 0 && (
              <span className="rounded-full bg-[#25d366] px-2.5 py-1 text-[11px] font-semibold text-white">
                {waiting} waiting
              </span>
            )}
          </div>
          <div className="shrink-0 border-b border-[#e9edef] px-3 pb-2.5 pt-2.5">
            <label htmlFor="desk-search" className="sr-only">
              Search conversations
            </label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#54656f]" aria-hidden="true" />
              <input id="desk-search" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search name, email or order" className="h-9 w-full rounded-lg border-0 bg-[#f0f2f5] pl-11 pr-3 text-sm text-[#111b21] placeholder:text-[#667781] focus:outline-none focus:ring-0" />
            </div>
            <div role="tablist" aria-label="Conversations" className="mt-2.5 flex gap-2 overflow-x-auto">
              {tabs.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={t.id === current.id}
                  onClick={() => setTab(t.id)}
                  className={cn("flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1.5 text-[13px] transition-colors", t.id === current.id ? "bg-[#d9fdd3] font-medium text-[#008069]" : "bg-[#f0f2f5] text-[#54656f] hover:bg-[#e9edef]")}
                >
                  {t.label}
                  <span className="tabular-nums opacity-70">{t.chats.length}</span>
                </button>
              ))}
            </div>
          </div>
          <div role="tabpanel" aria-label={current.label} className="min-h-0 flex-1 overflow-y-auto">
            {lists.loaded ? <ChatList chats={visible} selectedId={selected} onSelect={select} empty={needle ? "No conversations match your search." : current.empty} /> : <p className="p-6 text-center text-sm text-[#667781]">Loading…</p>}
          </div>
        </div>
        <div className={cn("min-h-0", !selected && "hidden md:block")}>
          {selected ? (
            <Thread
              key={selected}
              chatId={selected}
              me={user}
              onChanged={reload}
              onBack={() => setSelected(null)}
              customerOpen={wide ? columnOpen : drawerOpen}
              onToggleCustomer={() => (wide ? setColumnOpen((o) => !o) : setDrawerOpen(true))}
            />
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-4 border-b-[6px] border-[#25d366] bg-[#f0f2f5] p-8 text-center">
              <span className="flex h-24 w-24 items-center justify-center rounded-full bg-white text-[#00a884] shadow-sm">
                <MessagesSquare className="h-10 w-10" aria-hidden="true" />
              </span>
              <h2 className="font-sans text-[26px] font-light text-[#41525d]">Manushyam Support</h2>
              <p className="max-w-[420px] text-sm leading-relaxed text-[#667781]">Pick a conversation on the left to reply. New customer chats appear in the queue instantly — accept one to start helping.</p>
              <p className="mt-4 flex items-center gap-1.5 text-xs text-[#8696a0]">
                <Lock className="h-3 w-3" aria-hidden="true" /> Only your support team can see these conversations.
              </p>
            </div>
          )}
        </div>
        {showColumn && (
          <aside className="min-h-0 overflow-y-auto border-l border-[#e9edef] bg-white">
            <ChatCustomerPanel key={selected} chatId={selected} isAdmin={isAdmin} onClose={() => setColumnOpen(false)} />
          </aside>
        )}
      </div>
      {!wide && selected && (
        <Dialog open={drawerOpen} onClose={() => setDrawerOpen(false)} title="Customer details" hideTitle side="right" className="admin-scope w-full max-w-[520px] overflow-y-auto">
          <ChatCustomerPanel key={selected} chatId={selected} isAdmin={isAdmin} onClose={() => setDrawerOpen(false)} />
        </Dialog>
      )}
    </div>
  );
}
