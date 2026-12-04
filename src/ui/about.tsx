import { useState } from "react";
import {
  IconBrandDiscord,
  IconBrandGithub,
  IconExternalLink,
  IconHeart,
  IconMail,
} from "@tabler/icons-react";
import { t } from "../shared/i18n";
import { useLocale } from "./i18n";
import { CopyDiagnostics } from "./copy-diagnostics";

export function About() {
  useLocale();
  const [supportOpen, setSupportOpen] = useState(false);
  return (
    <div className="about">
      <section className="about-intro">
        <img src="./icons/128.png" width="80" height="80" alt="" />
        <div>
          <h2>{t("about_title")}</h2>
          <p>{t("about_intro")}</p>
        </div>
      </section>

      <section className="group">
        <header>
          <h2>{t("about_privacy_title")}</h2>
          <p>{t("about_privacy_text")}</p>
        </header>
        <ul className="privacy-points">
          <li>
            <strong>{t("about_sites_title")}</strong>
            <span>{t("about_sites_text")}</span>
          </li>
          <li>
            <strong>{t("about_local_title")}</strong>
            <span>{t("about_local_text")}</span>
          </li>
          <li>
            <strong>{t("about_noads_title")}</strong>
            <span>{t("about_noads_text")}</span>
          </li>
        </ul>
      </section>

      <section className="group about-diagnostics">
        <header>
          <h2>{t("about_diagnostics_title")}</h2>
          <p>{t("about_diagnostics_text")}</p>
        </header>
        <div>
          <CopyDiagnostics />
        </div>
      </section>

      <div className="about-grid">
        <section className="group">
          <header>
            <h2>{t("about_contact")}</h2>
            <p>{t("about_contact_note")}</p>
          </header>
          <div className="rows">
            <a
              className="contact-link"
              href="https://github.com/Lorcuz/WebScaly"
              target="_blank"
              rel="noopener noreferrer"
            >
              <IconBrandGithub size={20} stroke={1.7} aria-hidden="true" />
              <span>
                <small>GitHub</small>Lorcuz/WebScaly
              </span>
              <IconExternalLink className="external-mark" size={16} stroke={1.7} aria-hidden="true" />
            </a>
            <a className="contact-link" href="mailto:notlorcuz@gmail.com">
              <IconMail size={20} stroke={1.7} aria-hidden="true" />
              <span>
                <small>{t("about_email")}</small>notlorcuz@gmail.com
              </span>
            </a>
            <a
              className="contact-link"
              href="https://discord.com/users/754255237195235369"
              target="_blank"
              rel="noopener noreferrer"
            >
              <IconBrandDiscord size={20} stroke={1.7} aria-hidden="true" />
              <span>
                <small>Discord</small>Lorcuz
              </span>
              <IconExternalLink className="external-mark" size={16} stroke={1.7} aria-hidden="true" />
            </a>
          </div>
        </section>
        <section className="group support">
          <header>
            <h2>{t("about_support_title")}</h2>
            <p>{t("about_support_text")}</p>
          </header>
          <button
            className="btn"
            aria-expanded={supportOpen}
            aria-controls="support-qr"
            onClick={() => setSupportOpen(!supportOpen)}
          >
            <IconHeart size={18} stroke={1.7} aria-hidden="true" />
            {supportOpen ? t("about_support_hide") : t("about_support_show")}
          </button>
          <div id="support-qr" hidden={!supportOpen}>
            {supportOpen && (
              // Show only the QR region of the supplied image, without altering its pixels.
              <div
                className="qr-window"
                role="img"
                aria-label={t("about_support_qr")}
              >
                <img
                  src="./images/support-paypal.png"
                  width="815"
                  height="911"
                  alt=""
                />
              </div>
            )}
          </div>
        </section>
      </div>
      <p className="about-external-note">{t("about_third_party")}</p>
      <footer className="about-credit">
        <p>
          {t("about_built")}{" "}
          <img
            className="italy-flag"
            src="./images/italy.svg"
            width="22"
            height="22"
            alt="🇮🇹"
          />
        </p>
        <small>{t("about_by", { name: "Lorenzo Gresio" })}</small>
      </footer>
    </div>
  );
}
