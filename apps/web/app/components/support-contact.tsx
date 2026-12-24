import React from "react";

export function SupportContact() {
  const url = process.env.NEXT_PUBLIC_SUPPORT_CONTACT_URL;
  const label = process.env.NEXT_PUBLIC_SUPPORT_CONTACT_LABEL;
  if (!url || !label) return null;
  try {
    if (!["https:", "mailto:", "tel:"].includes(new URL(url).protocol))
      return null;
  } catch {
    return null;
  }
  return (
    <p>
      SmartQueue support · <a href={url}>{label}</a>
    </p>
  );
}
