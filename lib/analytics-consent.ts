export const ANALYTICS_CONSENT_KEY = "ideal_solutions_cookie_consent";

// Use the same explicit choice as the existing analytics installation. Storage
// can be unavailable in restricted browsers; the first-party cookie is a fallback.
export function hasAnalyticsConsent(): boolean {
  try {
    if (window.localStorage.getItem(ANALYTICS_CONSENT_KEY) === "accepted") return true;
  } catch {
    // Continue to the cookie fallback.
  }
  try {
    return document.cookie.split(";").some(cookie =>
      cookie.trim() === `${ANALYTICS_CONSENT_KEY}=accepted`);
  } catch {
    return false;
  }
}
