const link = /(?:https?:\/\/|www\.)[^\s<>]+/giu;
const credential = /\b(?:password|one[ -]time (?:code|password)|verification code|otp|security code|seed phrase|pin number)\b|මුරපදය|සත්‍යාපන කේතය|கடவுச்சொல்|சரிபார்ப்புக் குறியீடு/iu;
const request = /\b(?:reply|share|send|confirm|enter|provide|verify|give|submit)\b|යවන්න|ඇතුළත් කරන්න|அனுப்பவும்|உள்ளிடவும்/iu;
const prize = /\b(?:winner|lottery|claim (?:your|a) (?:prize|reward)|you(?:'ve| have) won)\b|ත්‍යාගය|பரிசை/iu;
const payment = /\b(?:fee|upfront|pay|transfer|deposit)\b|ගෙවන්න|செலுத்தவும்/iu;
const promotion = /\b(?:limited offer|guaranteed returns|free money|double your money|act now)\b|නොමිලේ මුදල්|இலவச பணம்/iu;

export function spamWarning(content: string) {
  const text = content.normalize("NFKC").toLowerCase();
  const links = text.match(link) ?? [];
  if (credential.test(text) && request.test(text) && (links.length > 0 || /\b(?:reply|send|share)\s+(?:me\s+)?(?:your|the)\b|යවන්න|அனுப்பவும்/iu.test(text))) {
    return "This message asks for a password or verification code.";
  }
  if (prize.test(text) && payment.test(text)) return "This message mentions a prize and asks about payment.";
  if (links.length >= 2 && promotion.test(text)) return "This message contains multiple links and a promotional claim.";
  return null;
}
