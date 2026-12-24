const crypto = require("crypto");
const { User } = require("../Models/User");
const { Order } = require("../Models/Order");
const { Address } = require("../Models/Address");
const { Cart, Wishlist } = require("../Models/Cart");
const { Notification } = require("../Models/Notification");
const { Chat, ChatMessage } = require("../Models/Chat");
const { RefreshToken } = require("../Models/RefreshToken");
const { Review } = require("../Models/Review");
const { hashPassword } = require("../Services/password");
const { revokeAllForUser } = require("../Services/tokens");
const { invalidateUser } = require("../Services/userCache");
const { sendMail, escapeHtml } = require("../Services/mailer");
const { enqueue } = require("../Services/mailQueue");
const { audit } = require("../Services/audit");
const { emit, evictFromRoom, chatRoom, STAFF_ROOM } = require("../Services/realtime");
const { escapeRegex } = require("../Services/search");
const { Product } = require("../Models/Product");
const { NewsletterSubscriber, ContactMessage } = require("../Models/Engagement");
const { SecurityEvent, IpRule } = require("../Models/Security");
const { priceCart } = require("../Services/pricing");
const security = require("../Services/security");
const { AuditLog } = require("../Models/AuditLog");
const { getEnv } = require("../Config/runtime");
const { sendAdminCode, checkAdminCode } = require("../Services/adminOtp");
const { AppError } = require("../Utils/AppError");


function adminView(user, stats) {
  return {
    ...user.toPublic(),
    isActive: user.isActive,
    deletedAt: user.deletedAt ?? null,
    anonymizedAt: user.anonymizedAt ?? null,
    blockedAt: user.blockedAt ?? null,
    blockedReason: user.blockedReason ?? null,
    lastLoginAt: user.lastLoginAt ?? null,
    ...(stats ? { orders: stats.orders ?? 0, spent: stats.spent ?? 0, lastOrderAt: stats.lastOrderAt ?? null } : {}),
  };
}

async function statsFor(userIds) {
  const rows = await Order.aggregate([
    { $match: { user: { $in: userIds } } },
    {
      $group: {
        _id: "$user",
        orders: { $sum: 1 },
        spent: { $sum: { $cond: [{ $and: [{ $ifNull: ["$invoiceNumber", false] }, { $not: [{ $in: ["$status", ["cancelled", "refunded"]] }] }] }, "$amounts.total", 0] } },
        lastOrderAt: { $max: "$createdAt" },
      },
    },
  ]);
  return new Map(rows.map((r) => [String(r._id), r]));
}

async function loadUser(id) {
  const user = await User.findById(id);
  if (!user) throw AppError.notFound("User not found");
  return user;
}

// The store must always keep at least one admin who can sign in.
async function assertNotLastAdmin(user) {
  if (user.role !== "admin" || !user.isActive || user.deletedAt) return;
  const others = await User.countDocuments({ _id: { $ne: user._id }, role: "admin", isActive: true, deletedAt: { $exists: false } });
  if (others === 0) throw new AppError(409, "LAST_ADMIN", "This is the only active admin. Make someone else an admin first.");
}

function assertNotSelf(req, user, message) {
  if (String(user._id) === req.user.id) throw new AppError(409, "SELF_CHANGE", message);
}

async function releaseAssignedChats(userId) {
  const chats = await Chat.find({ assignedTo: userId, status: "active" }).select("_id");
  if (!chats.length) return;
  await Chat.updateMany({ _id: { $in: chats.map((c) => c._id) } }, { $set: { status: "pending" }, $unset: { assignedTo: "", acceptedAt: "" } });
  for (const c of chats) {
    emit(STAFF_ROOM, "queue:updated", { chatId: String(c._id) });
    await evictFromRoom(chatRoom(c._id), (u) => String(u.id) !== String(userId));
  }
}

async function listUsers(req, res) {
  const { q, role, status, page, limit } = req.validatedQuery;
  const filter = {};
  if (role) filter.role = role;
  if (status === "deleted") filter.deletedAt = { $exists: true };
  else if (status === "blocked") Object.assign(filter, { blockedAt: { $exists: true }, deletedAt: { $exists: false } });
  else if (status === "inactive") Object.assign(filter, { isActive: false, blockedAt: { $exists: false }, deletedAt: { $exists: false } });
  else if (status) Object.assign(filter, { isActive: true, deletedAt: { $exists: false } });
  if (q) {
    const rx = new RegExp(escapeRegex(q), "i");
    filter.$or = [{ name: rx }, { email: rx }, { phone: rx }];
  }
  const [users, total, counts] = await Promise.all([
    User.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    User.countDocuments(filter),
    User.aggregate([{ $match: { deletedAt: { $exists: false } } }, { $group: { _id: "$role", n: { $sum: 1 } } }]),
  ]);
  const stats = await statsFor(users.map((u) => u._id));
  res.json({
    users: users.map((u) => adminView(u, stats.get(String(u._id)) ?? {})),
    total,
    page,
    pages: Math.max(1, Math.ceil(total / limit)),
    counts: Object.fromEntries(counts.map((c) => [c._id, c.n])),
  });
}

const DAY = 86400000;

// The customer's cart as they would see it, priced from the live catalogue. Read-only: the stored
// cart is never changed here (priceCart only drops/adjusts lines in its return value).
async function cartView(cart, userId) {
  if (!cart || !cart.items.length) return { lines: [], unavailable: [], count: 0, subtotal: 0, discount: 0, total: 0, coupon: null, issues: [], updatedAt: cart?.updatedAt ?? null };
  const priced = await priceCart({ items: cart.items.map((i) => ({ sku: i.sku, qty: i.qty })), couponCode: cart.couponCode, userId });
  const found = new Set(priced.lines.map((l) => l.sku));
  const addedAt = new Map(cart.items.map((i) => [i.sku, i.addedAt]));
  const stored = new Map(cart.items.map((i) => [i.sku, i.qty]));
  return {
    lines: priced.lines.map((l) => ({ sku: l.sku, slug: l.slug, name: l.name, variantLabel: l.variantLabel, image: l.image, price: l.price, mrp: l.mrp, qty: stored.get(l.sku) ?? l.qty, availableQty: l.qty, inStock: l.inStock, lowStock: l.lowStock, lineTotal: l.lineTotal, addedAt: addedAt.get(l.sku) ?? null })),
    // SKUs in the saved cart that are no longer sold (unpublished, archived or deleted).
    unavailable: cart.items.filter((i) => !found.has(i.sku)).map((i) => ({ sku: i.sku, qty: i.qty, addedAt: i.addedAt ?? null })),
    count: priced.count,
    subtotal: priced.subtotal,
    discount: priced.discount,
    total: priced.total,
    coupon: priced.coupon,
    issues: priced.issues,
    updatedAt: cart.updatedAt,
  };
}

async function getUser(req, res) {
  const user = await User.findById(req.params.id).select("+lockUntil +failedLoginCount");
  if (!user) throw AppError.notFound("User not found");
  const id = user._id;
  const since30 = new Date(Date.now() - 30 * DAY);

  const [stats, cancelled, orders, addresses, cart, wishlist, reviews, chats, chatCount, newsletter, contactCount, sessions, failedLogins, ips] = await Promise.all([
    statsFor([id]),
    Order.countDocuments({ user: id, status: "cancelled" }),
    Order.find({ user: id }).sort({ createdAt: -1 }).limit(20).select("orderNumber status paymentMethod amounts.total items.qty items.name items.image createdAt").lean(),
    Address.find({ user: id }).sort({ isDefault: -1, createdAt: -1 }).limit(20),
    Cart.findOne({ user: id }).lean(),
    Wishlist.findOne({ user: id }).lean(),
    Review.find({ user: id }).sort({ createdAt: -1 }).limit(20).populate("product", "name slug").lean(),
    Chat.find({ customer: id }).sort({ lastMessageAt: -1 }).limit(5).select("status lastMessageAt createdAt").lean(),
    Chat.countDocuments({ customer: id }),
    NewsletterSubscriber.findOne({ email: user.email }).select("status createdAt").lean(),
    ContactMessage.countDocuments({ email: user.email }),
    RefreshToken.find({ user: id, revokedAt: { $exists: false }, rotatedAt: { $exists: false }, expiresAt: { $gt: new Date() } }).sort({ createdAt: -1 }).limit(10).lean(),
    SecurityEvent.countDocuments({ $or: [{ user: id }, { email: user.email }], type: { $in: ["auth.login_failed", "auth.locked", "auth.otp_failed", "auth.otp_locked"] }, createdAt: { $gte: since30 } }),
    SecurityEvent.aggregate([
      { $match: { $or: [{ user: id }, { email: user.email }], ip: { $exists: true, $ne: null } } },
      { $group: { _id: "$ip", n: { $sum: 1 }, last: { $max: "$createdAt" }, country: { $last: "$country" } } },
      { $sort: { last: -1 } },
      { $limit: 10 },
    ]),
  ]);

  const [wishProducts, insights] = await Promise.all([wishlist?.products?.length ? Product.find({ _id: { $in: wishlist.products.slice(0, 50) } }) : [], userInsights(user)]);
  const st = stats.get(String(id)) ?? {};
  const paidOrders = (st.orders ?? 0) - cancelled;

  res.set("Cache-Control", "no-store");
  res.json({
    user: {
      ...adminView(user, st),
      lockedUntil: user.lockUntil && user.lockUntil > new Date() ? user.lockUntil : null,
      failedLoginCount: user.failedLoginCount ?? 0,
      updatedAt: user.updatedAt,
    },
    stats: { orders: st.orders ?? 0, spent: st.spent ?? 0, avgOrder: paidOrders > 0 ? Math.round((st.spent ?? 0) / paidOrders) : 0, cancelled, lastOrderAt: st.lastOrderAt ?? null },
    cart: await cartView(cart, id),
    wishlist: wishProducts.map((p) => {
      const c = p.toCard();
      return { id: c.id, slug: c.slug, name: c.name, image: c.image, price: c.price, inStock: c.inStock, status: p.status };
    }),
    addresses: addresses.map((a) => a.toPublic()),
    // Kept for older clients: the number of saved addresses.
    addressCount: addresses.length,
    recentOrders: orders.map((o) => ({
      id: String(o._id),
      orderNumber: o.orderNumber,
      status: o.status,
      paymentMethod: o.paymentMethod,
      total: o.amounts.total,
      items: o.items.reduce((n, i) => n + i.qty, 0),
      image: o.items.find((i) => i.image?.url)?.image ?? null,
      firstItem: o.items[0]?.name ?? null,
      createdAt: o.createdAt,
    })),
    reviews: reviews.map((r) => ({ id: String(r._id), rating: r.rating, title: r.title ?? "", body: r.body, status: r.status, product: r.product ? { name: r.product.name, slug: r.product.slug } : null, createdAt: r.createdAt })),
    support: {
      chats: chatCount,
      recentChats: chats.map((c) => ({ id: String(c._id), status: c.status, lastMessageAt: c.lastMessageAt, createdAt: c.createdAt })),
      contactMessages: contactCount,
      newsletter: newsletter?.status ?? null,
    },
    ...insights,
    security: {
      failedLogins30d: failedLogins,
      events: insights.securityEvents,
      sessions: sessions.map((t) => ({ id: String(t._id), startedAt: t.createdAt, expiresAt: t.expiresAt, ip: security.normalizeIp(t.ip) || null, userAgent: t.userAgent ?? null })),
      ips: ips.map((i) => ({ ip: i._id, events: i.n, lastSeen: i.last, country: i.country ?? null })),
      link: `/admin/security?tab=users&user=${id}`,
    },
  });
}

// Orders that count as a real sale (invoiced, not cancelled or refunded).
const SOLD = { invoiceNumber: { $exists: true }, status: { $nin: ["cancelled", "refunded"] } };

// Buying behaviour and account history for the full profile page.
async function userInsights(user) {
  const id = user._id;
  const [products, payments, refunds, coupons, firstOrder, contact, notifications, unread, history, events] = await Promise.all([
    Order.aggregate([
      { $match: { user: id, ...SOLD } },
      { $unwind: "$items" },
      { $group: { _id: "$items.sku", name: { $last: "$items.name" }, variant: { $last: "$items.variantLabel" }, slug: { $last: "$items.slug" }, image: { $last: "$items.image" }, units: { $sum: "$items.qty" }, spent: { $sum: "$items.lineTotal" }, orders: { $addToSet: "$_id" }, last: { $max: "$createdAt" } } },
      { $sort: { units: -1, spent: -1 } },
      { $limit: 20 },
    ]),
    Order.aggregate([{ $match: { user: id } }, { $group: { _id: "$paymentMethod", orders: { $sum: 1 }, amount: { $sum: { $cond: [{ $and: [{ $ifNull: ["$invoiceNumber", false] }, { $not: [{ $in: ["$status", ["cancelled", "refunded"]] }] }] }, "$amounts.total", 0] } } } }]),
    Order.find({ user: id, "refund.status": { $in: ["pending", "processed", "failed", "requested"] } }).sort({ "refund.processedAt": -1, createdAt: -1 }).limit(20).select("orderNumber refund paymentMethod amounts.total createdAt").lean(),
    Order.find({ user: id, "coupon.code": { $exists: true, $ne: null } }).sort({ createdAt: -1 }).limit(20).select("orderNumber coupon status createdAt").lean(),
    Order.findOne({ user: id }).sort({ createdAt: 1 }).select("createdAt").lean(),
    ContactMessage.find({ email: user.email }).sort({ createdAt: -1 }).limit(10).select("subject status message createdAt").lean(),
    Notification.find({ user: id }).sort({ createdAt: -1 }).limit(15).lean(),
    Notification.countDocuments({ user: id, readAt: { $exists: false } }),
    AuditLog.find({ resource: "user", resourceId: String(id) }).sort({ createdAt: -1 }).limit(30).lean(),
    SecurityEvent.find({ $or: [{ user: id }, { email: user.email }] }).sort({ createdAt: -1 }).limit(25).lean(),
  ]);
  const days = (d) => (d ? Math.floor((Date.now() - new Date(d).getTime()) / 86400000) : null);
  return {
    insights: {
      firstOrderAt: firstOrder?.createdAt ?? null,
      customerForDays: days(user.createdAt),
      products: products.map((p) => ({ sku: p._id, name: p.name, variantLabel: p.variant ?? null, slug: p.slug, image: p.image?.url ? { url: p.image.url, alt: p.image.alt || "" } : null, units: p.units, spent: p.spent, orders: p.orders.length, lastBoughtAt: p.last })),
      payments: Object.fromEntries(payments.map((p) => [p._id, { orders: p.orders, amount: p.amount }])),
      refunds: refunds.map((o) => ({ orderNumber: o.orderNumber, status: o.refund.status, amount: o.refund.amount ?? null, processedAt: o.refund.processedAt ?? null, paymentMethod: o.paymentMethod, orderTotal: o.amounts.total })),
      refundedTotal: refunds.filter((o) => o.refund.status === "processed").reduce((n, o) => n + (o.refund.amount ?? 0), 0),
      coupons: coupons.map((o) => ({ code: o.coupon.code, discount: o.coupon.discount ?? 0, orderNumber: o.orderNumber, status: o.status, at: o.createdAt })),
    },
    contactMessages: contact.map((m) => ({ id: String(m._id), subject: m.subject, status: m.status, preview: m.message.slice(0, 160), createdAt: m.createdAt })),
    notifications: { unread, recent: notifications.map((n) => ({ id: String(n._id), type: n.type, title: n.title, body: n.body ?? "", link: n.link ?? null, read: Boolean(n.readAt), createdAt: n.createdAt })) },
    adminHistory: history.map((h) => ({ id: String(h._id), action: h.action, summary: h.summary ?? null, actorEmail: h.actorEmail, actorRole: h.actorRole, before: h.before ?? null, after: h.after ?? null, ip: h.ip ? security.normalizeIp(h.ip) : null, createdAt: h.createdAt })),
    securityEvents: events.map((e) => ({ id: String(e._id), type: e.type, severity: e.severity, ip: e.ip ?? null, country: e.country ?? null, path: e.path ?? null, details: e.details ?? null, createdAt: e.createdAt })),
  };
}

const ORDERS_PAGE = 20;

// One page of a customer's orders, newest first (admin user profile and the support desk).
async function ordersPage(userId, { page = 1, status } = {}) {
  const filter = { user: userId, ...(status ? { status } : {}) };
  const [orders, total] = await Promise.all([
    Order.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * ORDERS_PAGE)
      .limit(ORDERS_PAGE)
      .select("orderNumber status paymentMethod amounts items coupon refund shipment.awb shipment.courier invoiceNumber address.city address.pincode createdAt deliveredAt")
      .lean(),
    Order.countDocuments(filter),
  ]);
  return {
    orders: orders.map((o) => ({
      id: String(o._id),
      orderNumber: o.orderNumber,
      status: o.status,
      paymentMethod: o.paymentMethod,
      amounts: o.amounts,
      coupon: o.coupon?.code ?? null,
      refund: o.refund?.status && o.refund.status !== "none" ? { status: o.refund.status, amount: o.refund.amount ?? null } : null,
      awb: o.shipment?.awb ?? null,
      courier: o.shipment?.courier ?? null,
      invoiceNumber: o.invoiceNumber ?? null,
      shipTo: o.address ? `${o.address.city} ${o.address.pincode}` : null,
      items: o.items.map((i) => ({ sku: i.sku, name: i.name, variantLabel: i.variantLabel, image: i.image?.url ? { url: i.image.url, alt: i.image.alt || "" } : null, qty: i.qty, price: i.price, lineTotal: i.lineTotal })),
      createdAt: o.createdAt,
      deliveredAt: o.deliveredAt ?? null,
    })),
    total,
    page,
    pages: Math.max(1, Math.ceil(total / ORDERS_PAGE)),
  };
}

async function userOrders(req, res) {
  const user = await User.exists({ _id: req.params.id });
  if (!user) throw AppError.notFound("User not found");
  res.set("Cache-Control", "no-store");
  res.json(await ordersPage(req.params.id, req.validatedQuery));
}

// Public IPs this account signed in from recently (security events + refresh tokens), newest first.
async function recentLoginIps(user, limit = 10) {
  const since = new Date(Date.now() - 90 * DAY);
  const [events, tokens] = await Promise.all([
    SecurityEvent.aggregate([{ $match: { user: user._id, type: "auth.login", createdAt: { $gte: since }, ip: { $exists: true, $ne: null } } }, { $group: { _id: "$ip", last: { $max: "$createdAt" } } }]),
    RefreshToken.aggregate([{ $match: { user: user._id, createdAt: { $gte: since }, ip: { $exists: true, $ne: null } } }, { $group: { _id: "$ip", last: { $max: "$createdAt" } } }]),
  ]);
  const latest = new Map();
  for (const row of [...events, ...tokens]) {
    const ip = security.normalizeIp(row._id);
    if (!ip || security.classifyIp(ip).scope !== "public") continue;
    if (!latest.has(ip) || row.last > latest.get(ip)) latest.set(ip, row.last);
  }
  return [...latest.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([ip]) => ip);
}

// Blocks the account (can't sign in, every session ends) and optionally the IPs it signed in from.
async function blockUser(req, res) {
  const user = await loadUser(req.params.id);
  if (user.deletedAt) throw new AppError(409, "USER_DELETED", "This account is deleted.");
  assertNotSelf(req, user, "You can’t block yourself.");
  await assertNotLastAdmin(user);
  const { reason, blockIps } = req.body;
  const before = { isActive: user.isActive, blockedAt: user.blockedAt ?? null };
  user.set({ isActive: false, blockedAt: new Date(), blockedReason: reason, blockedBy: req.user.id, tokenVersion: user.tokenVersion + 1 });
  await user.save();
  await revokeAllForUser(user._id);
  invalidateUser(user._id);
  await releaseAssignedChats(user._id);

  const blocked = [];
  if (blockIps) {
    const mine = security.normalizeIp(req.ip);
    const actor = await User.findById(req.user.id).select("email").lean();
    for (const ip of await recentLoginIps(user)) {
      if (ip === mine) continue;
      if (await security.findRule("allow", ip)) continue;
      const rule = await IpRule.findOneAndUpdate(
        { kind: "block", target: ip },
        { $setOnInsert: { kind: "block", target: ip, source: "manual", reason: `Blocked with account ${user.email}`.slice(0, 300), createdBy: req.user.id, createdByEmail: actor?.email, hits: 0 } },
        { new: true, upsert: true }
      );
      blocked.push({ id: String(rule._id), target: ip });
    }
    if (blocked.length) await security.reloadRules();
  }

  audit(req, { action: "user.block", resourceId: user._id, before, after: { isActive: false, blockedAt: user.blockedAt, blockedReason: reason, blockedIps: blocked.map((b) => b.target) }, summary: user.email });
  res.json({ user: adminView(user), blockedIps: blocked });
}

async function unblockUser(req, res) {
  const user = await loadUser(req.params.id);
  if (!user.blockedAt) return res.json({ user: adminView(user), ipRules: [] });
  const before = { blockedAt: user.blockedAt, blockedReason: user.blockedReason };
  user.blockedAt = undefined;
  user.blockedReason = undefined;
  user.blockedBy = undefined;
  if (!user.deletedAt) user.isActive = true;
  await user.save();
  invalidateUser(user._id);
  // IP rules created with the block are left in place; the admin decides whether to lift them.
  const rules = await IpRule.find({ kind: "block", reason: `Blocked with account ${user.email}`.slice(0, 300) }).select("target").lean();
  audit(req, { action: "user.unblock", resourceId: user._id, before, after: { blockedAt: null, isActive: user.isActive }, summary: user.email });
  return res.json({ user: adminView(user), ipRules: rules.map((r) => ({ id: String(r._id), target: r.target })) });
}

// Admin-created accounts get an unusable random password; the invite email sends them to
// "Forgot password" to choose their own (which also proves they own the address).
async function createUser(req, res) {
  const { name, email, phone, role } = req.body;
  if (await User.exists({ email })) throw new AppError(409, "CONFLICT", "An account with this email already exists", [{ path: "email", message: "Already registered" }]);
  const passwordHash = await hashPassword(crypto.randomBytes(32).toString("base64url"));
  let user;
  try {
    user = await User.create({ name, email, phone, role, passwordHash, emailVerifiedAt: new Date() });
  } catch (err) {
    if (err?.code === 11000) throw new AppError(409, "CONFLICT", "An account with this email already exists", [{ path: "email", message: "Already registered" }]);
    throw err;
  }
  const link = `${getEnv().APP_URL}/forgot-password`;
  enqueue("account-invite", () =>
    sendMail({
      to: email,
      subject: "Your Manushyam account is ready",
      heading: `Welcome, ${escapeHtml(name.split(" ")[0])}`,
      // nosemgrep: javascript.express.security.injection.raw-html-format.raw-html-format -- role is a validated enum, link comes from config
      bodyHtml: `<p>An account has been created for you at Manushyam${role !== "customer" ? ` with <strong>${role}</strong> access` : ""}.</p><p>To choose your password, open <a href="${link}">${link}</a> and enter this email address. We’ll send you a code to confirm it’s you.</p>`,
      text: `An account has been created for you at Manushyam. Choose your password at ${link} using this email address.`,
      meta: { kind: "invite" },
    })
  );
  audit(req, { action: "user.create", resourceId: user._id, after: { name, email, phone, role }, summary: email });
  res.status(201).json({ user: adminView(user, {}) });
}

async function updateUser(req, res) {
  const user = await loadUser(req.params.id);
  if (user.deletedAt) throw new AppError(409, "USER_DELETED", "Restore this account before changing it.");
  const { role, isActive } = req.body;
  if (isActive === true && user.blockedAt) throw new AppError(409, "USER_BLOCKED", "This account is blocked. Use “Unblock” to let them sign in again.");
  const demoting = role !== undefined && role !== user.role;
  const deactivating = isActive === false && user.isActive;
  if (demoting || deactivating) {
    assertNotSelf(req, user, "You can’t change your own role or deactivate yourself.");
    if (user.role === "admin") await assertNotLastAdmin(user);
  }
  const before = { name: user.name, phone: user.phone ?? null, role: user.role, isActive: user.isActive };
  if (req.body.phone === null) {
    user.phone = undefined;
    delete req.body.phone;
  }
  user.set(req.body);
  // A role change or deactivation ends every session, so new access tokens carry the new role.
  if (demoting || deactivating) user.tokenVersion += 1;
  await user.save();
  if (demoting || deactivating) await revokeAllForUser(user._id);
  invalidateUser(user._id);
  // Someone who is no longer an active team member must stop receiving their customers' messages:
  // their open conversations go back to the queue for the rest of the team.
  if ((demoting && user.role === "customer") || deactivating) await releaseAssignedChats(user._id);
  const after = { name: user.name, phone: user.phone ?? null, role: user.role, isActive: user.isActive };
  const action = demoting ? "user.role" : isActive !== undefined && isActive !== before.isActive ? (isActive ? "user.activate" : "user.deactivate") : "user.update";
  audit(req, { action, resourceId: user._id, before, after, summary: user.email });
  res.json({ user: adminView(user) });
}

// Soft delete (default): the account can't sign in and is hidden, but orders and history stay intact.
// Hard delete: removes the account and its personal data — only for accounts with no orders,
// because orders (GST invoices) must be kept.
// Step 1 of a delete: checks it's allowed, then emails the admin a code pinned to this account and mode.
async function deleteUserChallenge(req, res) {
  const user = await loadUser(req.params.id);
  assertNotSelf(req, user, "You can’t delete your own account here.");
  await assertNotLastAdmin(user);
  const { mode } = req.body;
  if (mode === "hard" && (await Order.exists({ user: user._id }))) throw new AppError(409, "HAS_ORDERS", "This customer has orders, which must be kept for GST. Use a soft delete instead.");
  res.json(await sendAdminCode(req, "delete_user", { userId: String(user._id), mode }));
}

async function deleteUser(req, res) {
  const user = await loadUser(req.params.id);
  assertNotSelf(req, user, "You can’t delete your own account here.");
  await assertNotLastAdmin(user);
  const { mode } = req.validatedQuery;
  await checkAdminCode(req, "delete_user", req.body ?? {}, { userId: String(user._id), mode }, "Start the delete again to get a new code.");

  if (mode === "hard") {
    if (await Order.exists({ user: user._id })) throw new AppError(409, "HAS_ORDERS", "This customer has orders, which must be kept for GST. Use a soft delete instead.");
    const chats = await Chat.find({ customer: user._id }).select("_id");
    await Promise.all([
      Address.deleteMany({ user: user._id }),
      Cart.deleteMany({ user: user._id }),
      Wishlist.deleteMany({ user: user._id }),
      Notification.deleteMany({ user: user._id }),
      RefreshToken.deleteMany({ user: user._id }),
      Review.deleteMany({ user: user._id }),
      ChatMessage.deleteMany({ chat: { $in: chats.map((c) => c._id) } }),
      Chat.deleteMany({ customer: user._id }),
    ]);
    await User.deleteOne({ _id: user._id });
    invalidateUser(user._id);
    audit(req, { action: "user.hardDelete", resourceId: user._id, before: { name: user.name, email: user.email, role: user.role }, summary: user.email });
    return res.json({ deleted: "hard" });
  }

  if (user.deletedAt) return res.json({ deleted: "soft" });
  user.set({ deletedAt: new Date(), isActive: false, tokenVersion: user.tokenVersion + 1 });
  await user.save();
  await revokeAllForUser(user._id);
  await releaseAssignedChats(user._id);
  invalidateUser(user._id);
  audit(req, { action: "user.softDelete", resourceId: user._id, before: { isActive: true, deletedAt: null }, after: { isActive: false, deletedAt: user.deletedAt }, summary: user.email });
  return res.json({ deleted: "soft" });
}

async function restoreUser(req, res) {
  const user = await loadUser(req.params.id);
  if (!user.deletedAt) return res.json({ user: adminView(user) });
  if (user.anonymizedAt) throw new AppError(409, "ANONYMIZED", "This customer deleted their account and their details were erased, so it can’t be restored.");
  const deletedAt = user.deletedAt;
  user.deletedAt = undefined;
  // A blocked account stays blocked (and inactive) after being restored.
  user.isActive = !user.blockedAt;
  await user.save();
  invalidateUser(user._id);
  audit(req, { action: "user.restore", resourceId: user._id, before: { deletedAt }, after: { deletedAt: null, isActive: true }, summary: user.email });
  return res.json({ user: adminView(user) });
}

module.exports = { userOrders, ordersPage, cartView, statsFor, listUsers, getUser, createUser, updateUser, deleteUser, deleteUserChallenge, restoreUser, blockUser, unblockUser };
