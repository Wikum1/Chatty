type ContactLink = { contactId: number; username: string };

export function readContactLink(search: string): ContactLink | null {
  const params = new URLSearchParams(search);
  const id = params.get("contact") ?? "";
  const username = params.get("username") ?? "";
  if (!/^[1-9]\d{0,9}$/.test(id) || Number(id) > 2147483647 || !/^[a-z][a-z0-9_]{2,23}$/.test(username)) return null;
  return { contactId: Number(id), username };
}

export function contactQuery(link: ContactLink | null) {
  return link ? "?" + new URLSearchParams({ contact: String(link.contactId), username: link.username }) : "";
}
