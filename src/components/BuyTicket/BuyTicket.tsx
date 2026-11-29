import { useTranslation } from "@/hooks/useTranslation";
import backgroundImage from "../../assets/background-2.jpg";
import {
  NEWSLETTER_ANCHOR,
  NewsletterSignup,
} from "../Newsletter/NewsletterSignup";
import BuyTicketButton from "./BuyTicketButton";

// Could be an env variable, but it's good enough for now
export const ARE_TICKETS_AVAILABLE = false;

function BuyTicket() {
  const { t } = useTranslation();

  return (
    <section
      id={ARE_TICKETS_AVAILABLE ? undefined : NEWSLETTER_ANCHOR}
      className="relative bg-cover bg-center flex items-center justify-center text-center w-full py-24"
      style={{
        backgroundImage: `url(${backgroundImage})`,
      }}
    >
      {/* Overlay */}
      <div className="absolute inset-0 bg-primary opacity-70"></div>

      {/* Content */}
      <div className="relative z-10 max-w-3xl px-4 text-white">
        <h3 className="text-xs text-secondary uppercase tracking-widest mb-4 font-semibold">
          {t({
            fr: "27 novembre 2026 — Montréal",
            en: "November 27, 2026 — Montreal",
          })}
        </h3>
        {ARE_TICKETS_AVAILABLE ? (
          <>
            <h3 className="text-4xl font-semibold text-white leading-tight mb-4">
              {t({
                fr: "Réservez votre place — 70$",
                en: "Get your ticket — $70",
              })}
            </h3>
            <div className="w-16 h-1 bg-white mx-auto mb-6"></div>

            <p className="text-lg mb-8">
              {t({
                fr: "Une journée de conférences, de networking et d'inspiration pour les devs de Montréal.",
                en: "A full day of talks, networking, and inspiration for Montreal's dev community.",
              })}
            </p>

            <BuyTicketButton />
          </>
        ) : (
          <>
            <h3 className="text-4xl font-semibold text-white leading-tight mb-4">
              {t({
                fr: "Merci pour cette édition 2026!",
                en: "Thank you for a great 2026!",
              })}
            </h3>
            <div className="w-16 h-1 bg-white mx-auto mb-6"></div>

            <p className="text-lg mb-8">
              {t({
                fr: "On remet ça en 2027. Laissez votre courriel pour savoir quand la billetterie et l'appel à conférenciers ouvriront. On vous écrit seulement pour les dates importantes. Pas de spam.",
                en: "We're doing it again in 2027. Leave your email to hear when tickets and the call for speakers open. We only write for key dates. No spam.",
              })}
            </p>

            <NewsletterSignup />
          </>
        )}
      </div>
    </section>
  );
}

export default BuyTicket;
