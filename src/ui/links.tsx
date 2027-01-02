// Links to webscaly.com. They are ordinary links the user follows in a new tab; the extension itself never
// contacts the website. (The page Chrome opens after an uninstall is set in shared/uninstall-url.ts.)
import type { ReactNode } from "react";
import { IconExternalLink } from "@tabler/icons-react";
import { t } from "../shared/i18n";

export const WEBSITE = "https://webscaly.com";
/** Optional donations: a plain link, nothing is loaded from there. */
export const SUPPORT_URL = "https://ko-fi.com/lorcuz";
export const SITE = {
  home: `${WEBSITE}/`,
  features: `${WEBSITE}/features/`,
  engines: `${WEBSITE}/features/#engines`,
  // The features page's frame generation section (the page opens at its top until the section is published).
  frameGen: `${WEBSITE}/features/#frame-generation`,
  help: `${WEBSITE}/help/`,
  compatibility: `${WEBSITE}/compatibility/`,
  changelog: `${WEBSITE}/changelog/`,
  privacy: `${WEBSITE}/privacy/`,
} as const;

/** A text link to a webscaly.com page, marked as opening in a new tab. */
export function SiteLink({ href, children, className = "" }: { href: string; children: ReactNode; className?: string }) {
  return (
    <a className={`site-link ${className}`.trim()} href={href} target="_blank" rel="noopener noreferrer">
      {children}
      <IconExternalLink className="external-mark" size={14} stroke={1.8} aria-hidden="true" />
      <span className="visually-hidden"> {t("link_new_tab")}</span>
    </a>
  );
}
