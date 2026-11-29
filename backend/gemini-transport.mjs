const recoverableModelStatuses = new Set([404, 500, 502, 503, 504]);

export async function requestGeminiReply(post, primaryModel, fallbackModel, body) {
  const useFallback = fallbackModel && fallbackModel !== primaryModel;
  if (useFallback) {
    try {
      const response = await post(primaryModel, body, 15000);
      if (!recoverableModelStatuses.has(response.status)) return await readReply(response);
      await response.body?.cancel();
    } catch (error) {
      if (!['TimeoutError', 'AbortError', 'TypeError'].includes(error.name)) throw error;
    }
    return readReply(await post(fallbackModel, body, 20000));
  }
  return readReply(await post(primaryModel, body, 30000));
}

async function readReply(response) {
  const data = await response.json().catch((error) => {
    if (error instanceof SyntaxError) return {};
    throw error;
  });
  return { response, data };
}
