"use client";

import { useEffect } from "react";
import { subscribeContactClicks } from "@/lib/contact-analytics";

export function ContactIntentTracking() {
  useEffect(subscribeContactClicks, []);
  return null;
}
