import { hasAnalyticsConsent } from "@/lib/analytics-consent";

// Contact clicks are intent signals, not completed calls, WhatsApp conversations
// or confirmed leads. They must not be imported as primary lead conversions.
// Dispatch is best effort, with no retry or navigation delay. Never send the
// destination number, link text, URL, query parameters or message to analytics.
const categories: Record<string, "server_installation" | "structured_cabling" | "data_centre" | "consultation"> = {
  "/services/data-centre-deployment/server-installation-configuration": "server_installation",
  "/services/structured-lan-cabling": "structured_cabling",
  "/services/data-centre-deployment": "data_centre",
  "/book-consultation": "consultation",
};

function onContactClick(event: MouseEvent) {
  try {
    if (event.defaultPrevented || event.button !== 0 || !hasAnalyticsConsent()) return;
    const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
    if (!(link instanceof HTMLAnchorElement)) return;
    const method = link.dataset.contactMethod;
    const source = link.dataset.contactSource;
    if (source !== "service_hero" && source !== "consultation" && source !== "footer") return;
    const url = new URL(link.href);
    const phone = method === "phone" && url.protocol === "tel:";
    const whatsapp = method === "whatsapp" && url.protocol === "https:" &&
      (url.hostname === "wa.me" || url.hostname === "api.whatsapp.com");
    if (!phone && !whatsapp) return;
    window.gtag?.("event", "contact_click", {
      contact_method: phone ? "phone" : "whatsapp",
      contact_source: source,
      service_category: categories[window.location.pathname] ?? "other",
    });
  } catch {
    // Neither analytics nor restricted browser APIs may interrupt the contact link.
  }
}

let subscribers = 0;

export function subscribeContactClicks() {
  // One document listener across Strict Mode, client navigation and overlapping
  // component instances. The final unmount removes that same listener.
  if (subscribers++ === 0) document.addEventListener("click", onContactClick);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (--subscribers === 0) document.removeEventListener("click", onContactClick);
  };
}
