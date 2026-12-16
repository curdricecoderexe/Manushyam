const { Notification } = require("../Models/Notification");
const { Chat } = require("../Models/Chat");
const chat = require("../Services/chat");
const { emit, userRoom } = require("../Services/realtime");
const { User } = require("../Models/User");
const { Address } = require("../Models/Address");
const { Cart, Wishlist } = require("../Models/Cart");
const { Product } = require("../Models/Product");
const { ordersPage, cartView, statsFor } = require("./adminUserController");
const { AppError } = require("../Utils/AppError");

// --- Notifications (always scoped to the signed-in user) ---------------------------------------

async function listNotifications(req, res) {
  const { unread, limit } = req.validatedQuery;
  const filter = { user: req.user.id, ...(unread === "1" ? { readAt: { $exists: false } } : {}) };
  const [list, unreadCount] = await Promise.all([Notification.find(filter).sort({ createdAt: -1, _id: -1 }).limit(limit), Notification.countDocuments({ user: req.user.id, readAt: { $exists: false } })]);
  res.set("Cache-Control", "no-store");
  res.json({ notifications: list.map((n) => n.toPublic()), unreadCount });
}

async function markNotificationRead(req, res) {
  const n = await Notification.findOneAndUpdate({ _id: req.params.id, user: req.user.id }, { $set: { readAt: new Date() } }, { new: true });
  if (!n) throw AppError.notFound("Notification not found");
  emit(userRoom(req.user.id), "notification:read", { id: String(n._id) });
  res.json({ notification: n.toPublic() });
}

async function markAllRead(req, res) {
  await Notification.updateMany({ user: req.user.id, readAt: { $exists: false } }, { $set: { readAt: new Date() } });
  emit(userRoom(req.user.id), "notification:read", { all: true });
  res.status(204).end();
}

// --- Chat: customer -----------------------------------------------------------------------------

async function openChat(req, res) {
  const c = await chat.openChat(req.user, req.body);
  res.status(201).json({ chat: chat.chatView(c, req.user) });
}

async function myChats(req, res) {
  const list = await Chat.find({ customer: req.user.id }).sort({ lastMessageAt: -1 }).limit(50).populate("assignedTo", "name");
  res.set("Cache-Control", "no-store");
  res.json({ chats: list.map((c) => chat.chatView(c, req.user)) });
}

async function getChat(req, res) {
  const c = await chat.loadChat(req.params.id, req.user);
  res.json({ chat: chat.chatView(c, req.user) });
}

async function chatMessages(req, res) {
  res.set("Cache-Control", "no-store");
  res.json(await chat.history(req.params.id, req.user, req.validatedQuery));
}

// REST fallback for sending (the widget uses the socket when connected).
async function sendMessage(req, res) {
  const msg = await chat.postMessage(req.params.id, req.user, req.body);
  res.status(201).json({ message: msg.toPublic() });
}

async function closeChat(req, res) {
  res.json({ chat: chat.chatView(await chat.closeChat(req.params.id, req.user), req.user) });
}

async function reopenChat(req, res) {
  res.json({ chat: chat.chatView(await chat.reopenChat(req.params.id, req.user), req.user) });
}

async function readChat(req, res) {
  await chat.markRead(req.params.id, req.user);
  res.status(204).end();
}

// --- Chat: staff desk ---------------------------------------------------------------------------

const withPeople = (q) => q.populate("assignedTo", "name").populate("customer", "name email phone");

async function queue(req, res) {
  const list = await withPeople(Chat.find({ status: "pending" }).sort({ createdAt: 1 }).limit(100));
  res.set("Cache-Control", "no-store");
  res.json({ chats: list.map((c) => chat.chatView(c, req.user)) });
}

async function myActive(req, res) {
  const list = await withPeople(Chat.find({ status: "active", assignedTo: req.user.id }).sort({ lastMessageAt: -1 }).limit(100));
  res.set("Cache-Control", "no-store");
  res.json({ chats: list.map((c) => chat.chatView(c, req.user)) });
}

async function acceptChat(req, res) {
  res.json({ chat: chat.chatView(await chat.acceptChat(req.params.id, req.user), req.user) });
}

// Admin: every conversation (any status, any agent).
async function allChats(req, res) {
  const { status, page } = req.validatedQuery;
  const filter = status ? { status } : {};
  const [list, total] = await Promise.all([
    withPeople(
      Chat.find(filter)
        .sort({ lastMessageAt: -1 })
        .skip((page - 1) * 30)
        .limit(30)
    ),
    Chat.countDocuments(filter),
  ]);
  res.json({ chats: list.map((c) => chat.chatView(c, req.user)), page, pages: Math.max(1, Math.ceil(total / 30)), total });
}

// --- Chat: the customer behind a conversation (staff and admins) ------------------------------
// Only for someone who may open the chat itself (staff: the queue and their own chats; admins: any),
// so an agent can answer "where is my order?" without leaving the desk. No security data (IPs,
// sessions, sign-in failures): that stays on the admin-only user profile.

async function customerOfChat(req) {
  const c = await chat.loadChat(req.params.id, req.user);
  const id = c.customer?._id;
  const user = id ? await User.findById(id) : null;
  if (!user || user.anonymizedAt) throw AppError.notFound("This customer's account no longer exists");
  return user;
}

async function chatCustomer(req, res) {
  const user = await customerOfChat(req);
  const id = user._id;
  const [stats, orders, addresses, cart, wishlist] = await Promise.all([
    statsFor([id]),
    ordersPage(id, { page: 1 }),
    Address.find({ user: id }).sort({ isDefault: -1, createdAt: -1 }).limit(20),
    Cart.findOne({ user: id }).lean(),
    Wishlist.findOne({ user: id }).lean(),
  ]);
  const wishProducts = wishlist?.products?.length ? await Product.find({ _id: { $in: wishlist.products.slice(0, 50) } }) : [];
  const st = stats.get(String(id)) ?? {};
  res.set("Cache-Control", "no-store");
  res.json({
    customer: {
      ...user.toPublic(),
      lastLoginAt: user.lastLoginAt ?? null,
      status: user.deletedAt ? "deleted" : user.blockedAt ? "blocked" : user.isActive === false ? "inactive" : "active",
    },
    stats: { orders: st.orders ?? 0, spent: st.spent ?? 0, lastOrderAt: st.lastOrderAt ?? null },
    orders,
    cart: await cartView(cart, id),
    addresses: addresses.map((a) => a.toPublic()),
    wishlist: wishProducts.map((p) => {
      const card = p.toCard();
      return { id: card.id, slug: card.slug, name: card.name, image: card.image, price: card.price, inStock: card.inStock, status: p.status };
    }),
  });
}

async function chatCustomerOrders(req, res) {
  const user = await customerOfChat(req);
  res.set("Cache-Control", "no-store");
  res.json(await ordersPage(user._id, req.validatedQuery));
}

module.exports = { listNotifications, markNotificationRead, markAllRead, openChat, myChats, getChat, chatMessages, sendMessage, closeChat, reopenChat, readChat, queue, myActive, acceptChat, allChats, chatCustomer, chatCustomerOrders };
