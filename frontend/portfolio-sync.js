export async function readPortfolioRow(client, userId) {
  const { data, error } = await client.from('portfolio_data')
    .select('data,updated_at').eq('user_id', userId).maybeSingle();
  if (error) throw error;
  return data;
}

export async function writePortfolioRow(client, userId, snapshot, expectedVersion) {
  const table = client.from('portfolio_data');
  const dataToSave = { ...snapshot, _syncProtocol: 2 };
  const { data, error } = expectedVersion
    ? await table.update({ data: dataToSave }).eq('user_id', userId)
      .eq('updated_at', expectedVersion).select('updated_at').maybeSingle()
    : await table.insert({ user_id: userId, data: dataToSave }).select('updated_at').single();

  if (error && (expectedVersion || error.code !== '23505')) throw error;
  if (!data || !data.updated_at || data.updated_at === expectedVersion) {
    return { status: 'conflict', row: await readPortfolioRow(client, userId) };
  }
  return { status: 'saved', version: data.updated_at };
}
