const link = /(?:https?:\/\/|www\.)[^\s<>]+/giu;
const credential = /\b(?:password|one[ -]time (?:code|password)|verification code|otp|security code|seed phrase|pin number)\b|මුරපදය|සත්‍යාපන කේතය|கடவுச்சொல்|சரிபார்ப்புக் குறியீடு/iu;
const request = /\b(?:reply|share|send|confirm|enter|provide|verify|give|submit)\b|යවන්න|ඇතුළත් කරන්න|அனுப்பவும்|உள்ளிடவும்/iu;
const prize = /\b(?:winner|lottery|claim (?:your|a) (?:prize|reward)|you(?:'ve| have) won)\b|ත්‍යාගය|பரிசை/iu;
const payment = /\b(?:fee|upfront|pay|transfer|deposit)\b|ගෙවන්න|செலுத்தவும்/iu;
const promotion = /\b(?:limited offer|guaranteed returns|free money|double your money|act now)\b|නොමිලේ මුදල්|இலவச பணம்/iu;
const urgency = /\b(?:urgent|immediately|right now|act now|within (?:the )?next \d+ (?:minutes?|hours?)|account (?:will be )?(?:closed|suspended|locked))\b|වහාම|ගිණුම අත්හිටුව|உடனடியாக|கணக்கு முடக்க/iu;
const authority = /\b(?:security team|bank support|customer support|account team|police officer|tax office|fraud department|new number)\b|බැංකු නිලධාරි|ආරක්ෂක කණ්ඩායම|வங்கி அதிகாரி|பாதுகாப்புக் குழு/iu;
const riskyTransfer = /\b(?:wire transfer|gift cards?|crypto(?:currency)?|prepaid card|new bank account|activation fee|processing fee|advance payment|pay first)\b|ක්‍රිප්ටෝ|සැකසුම් ගාස්තු|கிரிப்டோ|செயலாக்கக் கட்டணம்/iu;
const investment = /\b(?:guaranteed (?:returns|profits)|risk[ -]free profits|double your money|daily returns)\b|සහතික ලාභ|உத்தரவாத லாபம்/iu;
const loginPrompt = /\b(?:sign in|log in|login|unlock|verify (?:your )?account)\b|ගිණුම තහවුරු|கணக்கைச் சரிபார்க்க/iu;

function unusualSignInLink(value: string) {
  try {
    const url = new URL(value.startsWith("www.") ? "https://" + value : value);
    const host = url.hostname;
    return !!url.username || !!url.password || host.includes("xn--") ||
      /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.startsWith("[") ||
      /(?:^|\.)(?:bit\.ly|tinyurl\.com|t\.co|cutt\.ly)$/.test(host);
  } catch {
    return false;
  }
}

export function spamWarning(content: string) {
  const text = content.slice(0, 8000).normalize("NFKC").toLowerCase();
  const links = text.match(link) ?? [];
  if (credential.test(text) && request.test(text) && (links.length > 0 || /\b(?:reply|send|share)\s+(?:me\s+)?(?:your|the)\b|යවන්න|அனுப்பவும்/iu.test(text))) {
    return "This message asks for a password or verification code.";
  }
  if (prize.test(text) && payment.test(text)) return "This message mentions a prize and asks about payment.";
  if (authority.test(text) && urgency.test(text) && riskyTransfer.test(text) && (request.test(text) || payment.test(text))) {
    return "This message uses urgency and a claim of authority to request an unusual payment.";
  }
  if (links.length && investment.test(text) && (riskyTransfer.test(text) || payment.test(text))) {
    return "This message promises investment returns and asks about payment.";
  }
  if (loginPrompt.test(text) && request.test(text) && links.some(unusualSignInLink)) {
    return "This message asks you to sign in through a link that may conceal its destination.";
  }
  if (links.length >= 2 && promotion.test(text)) return "This message contains multiple links and a promotional claim.";
  return null;
}
