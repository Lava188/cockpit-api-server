"use strict";

const byId = (id) => document.getElementById(id);
const catalog = byId("catalog");
const placement = byId("placement");
const checkout = byId("checkout");
const planList = byId("plans");
const catalogStatus = byId("catalog-status");
const placementStatus = byId("placement-status");
const connectionStatus = byId("connection-status");
const copyStatus = byId("copy-status");
const retryCatalog = byId("retry-catalog");
const retryPlacement = byId("retry-placement");
const returnCatalog = byId("return-catalog");
const refreshOrder = byId("refresh-order");
const newOrder = byId("new-order");
const payment = byId("payment");
const qr = byId("qr");
const keyField = byId("order-key");
const keyLabel = document.querySelector('label[for="order-key"]');
const toggleKey = byId("toggle-key");
const recoveryInput = byId("recovery-input");
const recoveryStatus = byId("recovery-status");
const recoverSubmit = byId("recover-submit");
const receiptCode = byId("receipt-code");

const storageKey = "shop-tns.checkout.v1";
const pollInterval = 4_000;
const maxPollInterval = 60_000;
const amountFormat = new Intl.NumberFormat("vi-VN");
const deadlineFormat = new Intl.DateTimeFormat("vi-VN", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "Asia/Ho_Chi_Minh",
});
const durations = [
  [86_400, "ngày"],
  [3_600, "giờ"],
  [60, "phút"],
  [1, "giây"],
];
const states = {
  AWAITING_SOURCE: ["Chờ nguồn", "Shop TNS đã nhận yêu cầu. Khi giữ được nguồn đủ thời hạn, thông tin thanh toán sẽ hiện ở đây. Bạn có thể lưu mã tra cứu để quay lại."],
  SOURCE_REQUEST_EXPIRED: ["Yêu cầu đã hết hạn", "Bạn có thể gửi yêu cầu mới cho gói này."],
  AWAITING_PAYMENT: ["Chờ thanh toán", "Trạng thái sẽ tự cập nhật sau khi giao dịch được xác nhận."],
  PREPARING: ["Đã nhận tiền, đang chuẩn bị key", "Shop TNS đã nhận được tiền và đang chuẩn bị key cho bạn, thường mất vài phút. Key sẽ tự hiện ở trang này. Bạn có thể lưu mã đơn hàng để quay lại sau. Nếu không chuẩn bị được, shop sẽ liên hệ và hoàn tiền."],
  PAID: ["Đã thanh toán", "Shop TNS đang chuẩn bị thông tin truy cập cho gói của bạn."],
  FULFILLED: ["Đã giao gói", "Gói dịch vụ của bạn đã sẵn sàng."],
  EXPIRED: ["Đơn đã hết hạn", "Nếu bạn đã chuyển khoản, hãy giữ mã đơn hàng để liên hệ hỗ trợ."],
  REVIEW: ["Đang kiểm tra", "Đơn hàng đang được đối soát. Hãy giữ mã đơn hàng để liên hệ hỗ trợ khi cần."],
  REFUND_PENDING: ["Đang chờ hoàn tiền", "Đơn hàng đang được xử lý hoàn tiền."],
  REFUNDED: ["Đã hoàn tiền", "Đơn hàng đã được hoàn tiền."],
};
// A transfer with the wrong amount closes the order. The buyer is refunded and starts a new order.
const mismatchStates = {
  REVIEW: ["Đã hủy, chờ hoàn tiền", "Shop TNS sẽ hoàn lại khoản tiền đã nhận cho bạn."],
  REFUND_PENDING: ["Đang hoàn tiền", "Khoản tiền đã nhận đang được hoàn lại cho bạn."],
  REFUNDED: ["Đã hoàn tiền", "Khoản tiền đã nhận đã được hoàn lại cho bạn."],
};
const attentionStates = new Set(["EXPIRED", "REVIEW", "REFUND_PENDING", "REFUNDED"]);
const terminalStates = new Set(["SOURCE_REQUEST_EXPIRED", "EXPIRED", "REFUNDED"]);

let attempt = null;
let order = null;
let storageAvailable = true;
let checking = false;
let recovering = false;
let pollTimer;
let deadlineTimer;
let copyTimer;
let failures = 0;
let keyVisible = false;

function setText(element, value) {
  if (element.textContent !== value) element.textContent = value;
}

function showText(element, value) {
  setText(element, value);
  element.hidden = !value;
}

function showView(view, focusHeading = false) {
  for (const section of [catalog, placement, checkout]) section.hidden = section !== view;
  if (focusHeading) view.querySelector("h1").focus();
}

function validPlanId(id) {
  return typeof id === "string" ? id.length > 0 : Number.isSafeInteger(id);
}

function readAttempt() {
  try {
    const raw = sessionStorage.getItem(storageKey);
    if (!raw) return null;
    const saved = JSON.parse(raw);
    if (typeof saved?.reference === "string" && saved.reference &&
        typeof saved.webToken === "string" && saved.webToken) return saved;
    if (validPlanId(saved?.planId) && typeof saved.requestId === "string" && saved.requestId) {
      return saved;
    }
  } catch {
    storageAvailable = false;
  }
  return null;
}

function rememberAttempt() {
  try {
    if (attempt) sessionStorage.setItem(storageKey, JSON.stringify(attempt));
    else sessionStorage.removeItem(storageKey);
    storageAvailable = true;
  } catch {
    storageAvailable = false;
  }
  byId("storage-status").hidden = storageAvailable;
}

async function api(path, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await fetch("/shop/api/" + path, {
      ...options,
      mode: "same-origin",
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok) {
      const error = new Error("Shop API request failed");
      error.status = response.status;
      throw error;
    }
    return await response.json();
  } finally {
    clearTimeout(timeout);
  }
}

function formatAmount(amount) {
  if (typeof amount !== "string" || !/^\d+$/.test(amount)) return "";
  return amountFormat.format(BigInt(amount)) + " ₫";
}

function formatDuration(duration) {
  if (!Number.isSafeInteger(duration) || duration <= 0) return "";
  const parts = [];
  for (const [size, unit] of durations) {
    const count = Math.floor(duration / size);
    if (count) parts.push(amountFormat.format(count) + " " + unit);
    duration %= size;
  }
  return parts.join(" ");
}

function planCard(plan) {
  const card = document.createElement("article");
  card.className = "panel plan";
  const name = document.createElement("h2");
  name.textContent = plan.name;
  card.append(name);

  const duration = formatDuration(plan.durationSeconds);
  for (const detail of [duration && "Thời hạn " + duration, plan.description]) {
    if (typeof detail !== "string" || !detail) continue;
    const paragraph = document.createElement("p");
    paragraph.textContent = detail;
    card.append(paragraph);
  }

  const purchase = document.createElement("div");
  purchase.className = "purchase";
  const price = document.createElement("p");
  price.className = "plan-price";
  price.textContent = formatAmount(plan.amountVnd);
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = plan.requestFirst ? "Yêu cầu gói" : "Chọn gói";
  button.setAttribute("aria-label", button.textContent + " " + plan.name);
  button.addEventListener("click", () => startOrder(plan.id));
  purchase.append(price, button);
  card.append(purchase);
  return card;
}

async function loadCatalog() {
  retryCatalog.disabled = true;
  planList.replaceChildren();
  showText(catalogStatus, "Đang tải danh sách gói…");

  try {
    const result = await api("catalog");
    if (!Array.isArray(result?.plans)) throw new Error("Invalid catalog");
    const plans = result.plans.filter((plan) => validPlanId(plan?.id) &&
      typeof plan.name === "string" && plan.name && formatAmount(plan.amountVnd));
    if (!plans.length) {
      showText(catalogStatus, "Hiện chưa có gói dịch vụ để mua.");
      retryCatalog.hidden = false;
      return;
    }
    if (document.activeElement === retryCatalog) byId("catalog-title").focus();
    retryCatalog.hidden = true;
    showText(catalogStatus, "");
    planList.append(...plans.map(planCard));
  } catch (error) {
    const unavailable = [403, 404, 410, 503].includes(error.status);
    showText(catalogStatus, unavailable
      ? "Cửa hàng hiện chưa mở hoặc đang tạm ngưng."
      : "Chưa tải được danh sách gói. Bạn có thể thử lại.");
    retryCatalog.hidden = false;
  } finally {
    retryCatalog.disabled = false;
  }
}

function startOrder(planId) {
  if (attempt || recovering) return;
  if (!globalThis.crypto?.randomUUID) {
    showText(catalogStatus, "Hãy mở cửa hàng qua kết nối HTTPS để tạo đơn.");
    return;
  }
  attempt = {planId, requestId: crypto.randomUUID()};
  rememberAttempt();
  recoveryInput.value = "";
  setText(recoveryStatus, "");
  showView(placement, true);
  void placeOrder();
}

async function placeOrder() {
  retryPlacement.hidden = true;
  returnCatalog.hidden = true;
  const placing = storageAvailable
    ? "Đang tạo đơn hàng…"
    : "Đang tạo đơn hàng. Hãy giữ tab mở vì trình duyệt không lưu được phiên này.";
  setText(placementStatus, placing);

  try {
    const result = await api("orders", {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify(attempt),
    });
    if (typeof result?.reference !== "string" || !result.reference ||
        typeof result.webToken !== "string" || !result.webToken) {
      throw new Error("Invalid checkout response");
    }

    attempt = {reference: result.reference, webToken: result.webToken};
    rememberAttempt();
    // Keep the bearer token out of the order object used to render the page.
    const {webToken, ...placedOrder} = result;
    showView(checkout, true);
    renderOrder(placedOrder);
    scheduleCheck(0);
  } catch (error) {
    const rejected = [400, 404, 409, 422].includes(error.status);
    setText(placementStatus, rejected
      ? "Chưa thể tạo đơn cho gói này. Hãy thử lại hoặc chọn gói khác."
      : "Chưa xác nhận được đơn hàng. Hãy thử lại đơn này để tiếp tục.");
    retryPlacement.hidden = false;
    returnCatalog.hidden = !rejected;
  }
}

function scheduleCheck(delay) {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(checkOrder, delay);
}

function getSafeUrl(value, allowSameOrigin = false) {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value, location.origin);
    if (url.username || url.password) return null;
    if (url.protocol === "https:" || (allowSameOrigin && url.origin === location.origin)) return url.href;
  } catch {
    // Optional URLs may be unavailable.
  }
  return null;
}

function setQr(url) {
  const qrPanel = byId("qr-panel");
  if (!url) {
    qrPanel.hidden = true;
    qr.removeAttribute("src");
  } else if (qr.getAttribute("src") !== url) {
    qrPanel.hidden = true;
    qr.src = url;
  }
}

function renderPayment() {
  clearTimeout(deadlineTimer);
  const awaiting = order?.state === "AWAITING_PAYMENT";
  const expires = Date.parse(order?.expiresAt);
  const expired = Number.isFinite(expires) && expires <= Date.now();
  const amount = formatAmount(order?.amountVnd);
  const ready = awaiting && !expired && Number.isFinite(expires) && amount &&
    order.bankName && order.accountNumber && order.accountName;
  payment.hidden = !ready;

  if (!ready) {
    setQr(null);
    return expired && awaiting
      ? "Thời hạn chuyển khoản đã hết. Đang kiểm tra trạng thái đơn hàng."
      : "";
  }

  setText(byId("payment-deadline"), "Chuyển khoản trước " + deadlineFormat.format(expires) + " (giờ Việt Nam).");
  setText(byId("bank-name"), order.bankName);
  setText(byId("account-number"), order.accountNumber);
  setText(byId("account-name"), order.accountName);
  setText(byId("transfer-amount"), order.amountVnd);
  setText(byId("transfer-reference"), attempt.reference);
  setQr(getSafeUrl(order.qrUrl, true));
  deadlineTimer = setTimeout(() => renderOrder(order), Math.min(expires - Date.now(), 2_147_483_647));
  return "";
}

function renderKey() {
  const available = order?.state === "FULFILLED" && typeof order.key === "string" && !!order.key;
  byId("delivery").hidden = !available;
  if (!available) keyVisible = false;

  keyField.hidden = !keyVisible;
  keyLabel.hidden = !keyVisible;
  keyField.value = keyVisible ? order.key : "";
  toggleKey.setAttribute("aria-expanded", String(keyVisible));
  setText(toggleKey, keyVisible ? "Ẩn khóa API" : "Hiện khóa API");

  const gateway = available && typeof order.gatewayUrl === "string" ? order.gatewayUrl : "";
  byId("gateway-row").hidden = !gateway;
  setText(byId("gateway-url"), gateway);
  return available;
}

function renderSupport(support) {
  const details = typeof support === "string" ? support : [support?.message, support?.email, support?.phone]
    .filter((value) => typeof value === "string" && value).join("\n");
  const link = getSafeUrl(support?.url ?? (typeof support === "string" && /^https:\/\//i.test(support) ? support : null));
  const supportLink = byId("support-link");
  showText(byId("support-detail"), link === details ? "" : details);
  supportLink.hidden = !link;
  if (link) supportLink.href = link;
  else supportLink.removeAttribute("href");
  byId("support").hidden = !details && !link;
}

// The refund notice is a card: headline, refund progress, one fact per row, then what to do next.
function noticeFor(state, mismatch, amount) {
  const refunded = state === "REFUNDED";
  const received = formatAmount(order?.receivedVnd);
  const refundedAmount = formatAmount(order?.refundedVnd);
  const paidSoFar = formatAmount(order?.refundPaidVnd);
  const references = Array.isArray(order?.refundReferences)
    ? order.refundReferences.filter(value => typeof value === "string" && value) : [];
  const step = refunded ? 3 : state === "REFUND_PENDING" ? 2 : 1;
  return {
    tone: refunded ? "success" : "attention",
    icon: refunded ? "✓" : "!",
    title: refunded ? "Đã hoàn tiền cho đơn này" : mismatch ? "Đơn hàng đã bị hủy" : "Đang hoàn tiền cho đơn này",
    lead: refunded ? "Khoản tiền bạn đã chuyển đã được hoàn lại vào tài khoản ngân hàng của bạn." :
      !mismatch ? "Shop TNS đang hoàn lại khoản tiền bạn đã chuyển cho đơn này." :
      state === "REFUND_PENDING" ? "Số tiền chuyển khoản không khớp. Shop TNS đang hoàn lại tiền cho bạn." :
        "Số tiền chuyển khoản không khớp nên đơn đã được hủy. Shop TNS sẽ hoàn lại tiền cho bạn.",
    progress: mismatch ? [["Đã hủy đơn", 1], ["Đang hoàn tiền", 2], ["Đã hoàn tiền", 3]]
      .map(([label, index]) => [label, index < step || refunded ? "done" : index === step ? "current" : ""]) : [],
    facts: [
      ["Cần thanh toán", amount],
      ["Bạn đã chuyển", received, mismatch ? "bad" : ""],
      refunded ? ["Đã hoàn lại", refundedAmount, "good"] : ["Đã hoàn một phần", paidSoFar, "good"],
      ["Mã giao dịch hoàn tiền", references.join(", "), "", true],
      mismatch ? ["Lý do", "Số tiền chuyển khoản không khớp"] : null,
    ].filter(fact => fact && fact[1]),
    steps: refunded ? [["Kiểm tra lịch sử giao dịch ngân hàng của bạn."], ["Để mua gói, bấm ", "Chọn gói mới", "."]] : !mismatch ? [
      ["", "Không chuyển thêm", " cho mã đơn này."],
      ["Trang đơn hàng này tự cập nhật khi đã hoàn đủ. Nếu đóng trang, mở lại bằng mã khôi phục."],
      ["Giữ mã đơn hàng nếu cần liên hệ hỗ trợ."],
    ] : [
      ["", "Không chuyển thêm", " cho mã đơn này."],
      ["Để mua gói, bấm ", "Chọn gói mới", " và chuyển đúng số tiền."],
      ["Giữ mã đơn hàng nếu cần liên hệ hỗ trợ."],
    ],
  };
}

function renderNotice(notice) {
  const section = byId("order-notice");
  const signature = notice ? JSON.stringify(notice) : "";
  section.hidden = !notice;
  if (!notice || section.dataset.signature === signature) return;
  section.dataset.signature = signature;
  section.dataset.tone = notice.tone;
  setText(byId("notice-icon"), notice.icon);
  setText(byId("notice-title"), notice.title);
  setText(byId("notice-lead"), notice.lead);
  const progress = byId("notice-progress");
  progress.hidden = !notice.progress.length;
  progress.replaceChildren(...notice.progress.map(([label, step]) => {
    const item = document.createElement("li");
    item.textContent = label;
    if (step) item.dataset.step = step;
    if (step === "current") item.setAttribute("aria-current", "step");
    return item;
  }));
  byId("notice-facts").replaceChildren(...notice.facts.map(([label, value, tone, code]) => {
    const row = document.createElement("div");
    const term = document.createElement("dt");
    const detail = document.createElement("dd");
    term.textContent = label;
    detail.textContent = value;
    if (tone) detail.dataset.tone = tone;
    if (code) detail.className = "identifier";
    row.append(term, detail);
    return row;
  }));
  byId("notice-steps").replaceChildren(...notice.steps.map(([before, strong, after]) => {
    const item = document.createElement("li");
    item.append(before);
    if (strong) {
      const emphasis = document.createElement("strong");
      emphasis.textContent = strong;
      item.append(emphasis, after);
    }
    return item;
  }));
}

function renderOrder(updated) {
  order = updated;
  const state = order?.state;
  const amount = formatAmount(order?.amountVnd);
  const mismatch = order?.issue === "AMOUNT_MISMATCH" && Object.hasOwn(mismatchStates, state);
  const status = mismatch ? mismatchStates[state] : Object.hasOwn(states, state) ? states[state] : null;

  setText(byId("reference"), attempt?.reference ?? "");
  showText(byId("plan-name"), typeof order?.planName === "string" ? order.planName : "");
  byId("order-amount-row").hidden = !amount;
  setText(byId("order-amount"), amount);

  const orderState = byId("order-state");
  setText(orderState, status?.[0] ?? "Đang kiểm tra trạng thái");
  orderState.dataset.tone = attentionStates.has(state) && state !== "REFUNDED" ? "attention" : "neutral";

  const paymentMessage = renderPayment();
  const keyReady = renderKey();
  let message = paymentMessage || status?.[1] || "Hãy đợi trạng thái đơn hàng được xác nhận.";
  const requestDeadline = Date.parse(order?.expiresAt);
  if (state === "AWAITING_SOURCE" && Number.isFinite(requestDeadline)) {
    message += " Yêu cầu có hiệu lực đến " + deadlineFormat.format(requestDeadline) + " (giờ Việt Nam).";
  }
  if (state === "AWAITING_PAYMENT" && payment.hidden && !paymentMessage) {
    message = "Thông tin chuyển khoản chưa đầy đủ. Hãy kiểm tra lại trạng thái.";
  }
  if (state === "FULFILLED" && !keyReady) {
    message = "Khóa API chưa hiển thị. Hãy kiểm tra lại hoặc liên hệ hỗ trợ với mã đơn hàng.";
  }
  // Any refund in progress or done is shown to the buyer, whatever caused it.
  const notice = mismatch || state === "REFUNDED" || state === "REFUND_PENDING" ? noticeFor(state, mismatch, amount) : null;
  renderNotice(notice);
  showText(byId("order-message"), notice ? "" : message);

  renderSupport(order?.support);
  newOrder.hidden = !keyReady && !terminalStates.has(state) && !mismatch;
}

async function lookupOrder(owner) {
  const result = await api("orders/" + encodeURIComponent(owner.reference), {
    headers: {Authorization: "Bearer " + owner.webToken},
  });
  if (result?.reference !== owner.reference || typeof result.state !== "string") {
    throw new Error("Invalid order response");
  }
  return result;
}

function acceptOrder(result) {
  failures = 0;
  showText(connectionStatus, "");
  renderOrder(result);
  // A refunded order can reopen if another transfer arrives, so it keeps a slow check.
  if (result.state === "REFUNDED") {
    scheduleCheck(maxPollInterval);
  } else if (!terminalStates.has(result.state) && !(result.state === "FULFILLED" && result.key)) {
    scheduleCheck(attentionStates.has(result.state) || result.state === "AWAITING_SOURCE" ? 15_000 : pollInterval);
  }
}

async function recoverOrder(event) {
  event.preventDefault();
  if (attempt || recovering) return;
  const match = /^tns1\.(SE[A-F0-9]{20})\.([A-Za-z0-9_-]{43})$/.exec(recoveryInput.value.trim());
  if (!match) {
    setText(recoveryStatus, "Mã khôi phục không hợp lệ. Hãy kiểm tra và dán lại toàn bộ mã.");
    recoveryInput.focus();
    return;
  }

  const owner = {reference: match[1], webToken: match[2]};
  recoveryInput.value = "";
  recovering = true;
  recoverSubmit.disabled = true;
  setText(recoveryStatus, "Đang kiểm tra mã khôi phục…");
  try {
    const result = await lookupOrder(owner);
    attempt = owner;
    rememberAttempt();
    setText(recoveryStatus, "");
    showView(checkout, true);
    acceptOrder(result);
  } catch (error) {
    setText(recoveryStatus, [400, 401, 403, 404, 410].includes(error.status)
      ? "Không tìm thấy đơn có mã này. Hãy kiểm tra mã khôi phục và thử lại."
      : "Chưa tra cứu được đơn. Hãy dán lại mã để thử lại.");
    recoveryInput.focus();
  } finally {
    recovering = false;
    recoverSubmit.disabled = false;
  }
}

async function checkOrder() {
  if (!attempt?.webToken || checking) return;
  checking = true;
  refreshOrder.setAttribute("aria-busy", "true");
  clearTimeout(pollTimer);

  try {
    acceptOrder(await lookupOrder(attempt));
  } catch (error) {
    if ([401, 403, 404, 410].includes(error.status)) {
      renderOrder(null);
      showText(connectionStatus, "Hiện chưa truy cập được đơn hàng. Hãy thử kiểm tra lại và giữ mã đơn nếu cần hỗ trợ.");
    } else {
      failures += 1;
      showText(connectionStatus, "Kết nối bị gián đoạn. Cửa hàng sẽ tự thử lại. Bạn cũng có thể kiểm tra ngay.");
      scheduleCheck(Math.min(maxPollInterval, pollInterval * 2 ** Math.min(failures, 4)));
    }
  } finally {
    checking = false;
    refreshOrder.removeAttribute("aria-busy");
  }
}

function returnToCatalog() {
  if (checking) return;
  clearTimeout(pollTimer);
  clearTimeout(deadlineTimer);
  clearTimeout(copyTimer);
  failures = 0;
  clearReceiptCode();
  attempt = null;
  rememberAttempt();
  renderOrder(null);
  showText(connectionStatus, "");
  setText(copyStatus, "");
  showView(catalog, true);
  void loadCatalog();
}

async function copyValue(value, successMessage, fallback) {
  if (!value) return;
  let message = successMessage;
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    fallback();
    message = "Hãy dùng chức năng sao chép của thiết bị để sao chép phần đã chọn.";
  }
  if (!checkout.hidden) {
    setText(copyStatus, message);
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => setText(copyStatus, ""), 5_000);
  }
}

function selectText(id) {
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(byId(id));
  selection.removeAllRanges();
  selection.addRange(range);
}

function clearReceiptCode() {
  receiptCode.value = "";
  receiptCode.hidden = true;
  byId("receipt-label").hidden = true;
}

byId("recover-order").addEventListener("submit", recoverOrder);
receiptCode.addEventListener("blur", clearReceiptCode);
byId("copy-recovery").addEventListener("click", () => {
  const owner = attempt;
  if (!owner?.webToken) return;
  const code = "tns1." + owner.reference + "." + owner.webToken;
  void copyValue(code, "Đã sao chép mã khôi phục.", () => {
    if (attempt !== owner) return;
    byId("receipt-label").hidden = false;
    receiptCode.hidden = false;
    receiptCode.value = code;
    receiptCode.focus();
    receiptCode.select();
  });
});

retryCatalog.addEventListener("click", loadCatalog);
retryPlacement.addEventListener("click", () => {
  byId("placement-title").focus();
  void placeOrder();
});
returnCatalog.addEventListener("click", returnToCatalog);
refreshOrder.addEventListener("click", checkOrder);
newOrder.addEventListener("click", returnToCatalog);
qr.addEventListener("load", () => {
  byId("qr-panel").hidden = !qr.hasAttribute("src") || payment.hidden;
});
qr.addEventListener("error", () => {
  byId("qr-panel").hidden = true;
});

byId("copy-amount").addEventListener("click", () => {
  if (!payment.hidden) void copyValue(order.amountVnd, "Đã sao chép số tiền.", () => selectText("transfer-amount"));
});
byId("copy-reference").addEventListener("click", () => {
  if (!payment.hidden) {
    void copyValue(attempt.reference, "Đã sao chép nội dung chuyển khoản.", () => selectText("transfer-reference"));
  }
});
toggleKey.addEventListener("click", () => {
  keyVisible = !keyVisible;
  renderKey();
});
byId("copy-key").addEventListener("click", () => {
  if (byId("delivery").hidden) return;
  const key = order.key;
  void copyValue(key, "Đã sao chép khóa API.", () => {
    if (order?.key !== key) return;
    keyVisible = true;
    renderKey();
    keyField.focus();
    keyField.select();
  });
});

attempt = readAttempt();
if (attempt?.webToken) {
  showView(checkout);
  renderOrder(null);
  void checkOrder();
} else if (attempt) {
  showView(placement);
  setText(placementStatus, "Lần tạo đơn trước chưa được xác nhận. Hãy thử lại đơn này để tiếp tục.");
  retryPlacement.hidden = false;
} else {
  void loadCatalog();
}
