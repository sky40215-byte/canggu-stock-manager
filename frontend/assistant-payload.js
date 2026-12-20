export function fitAssistantMessages(payload, maxBytes = 15000) {
  const request = { ...payload, messages: [...payload.messages] };
  const bytes = () => new TextEncoder().encode(JSON.stringify(request)).length;
  while (request.messages.length > 1 && bytes() > maxBytes) request.messages.shift();
  if (bytes() > maxBytes) throw new Error('問題內容過長，請縮短後再送出。');
  return request;
}
