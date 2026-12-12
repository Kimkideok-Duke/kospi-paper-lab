// Exact read allowlist. This adapter has no order, cancellation or transfer method.
export async function brokerRead(transport, token, kind, params = {}) {
  const symbol = value => typeof value === 'string' && /^[A-Z0-9.\-]{1,20}$/.test(value);
  const account = Number(params.accountSeq);
  const scoped = ['holdings', 'cash'].includes(kind);
  if (scoped && (!Number.isSafeInteger(account) || account <= 0)) throw Error('계좌를 선택해 주세요.');
  let path, query = {};
  if (kind === 'accounts') path = 'accounts';
  else if (kind === 'holdings') path = 'holdings';
  else if (kind === 'cash' && ['KRW', 'USD'].includes(params.currency)) { path = 'buying-power'; query.currency = params.currency; }
  else if (kind === 'prices' && Array.isArray(params.symbols) && params.symbols.length <= 200 && params.symbols.length && params.symbols.every(symbol)) { path = 'prices'; query.symbols = params.symbols.join(','); }
  else if (kind === 'book' && symbol(params.symbol)) { path = 'orderbook'; query.symbol = params.symbol; }
  else if (kind === 'daily' && ['091160','396500','0167A0'].includes(params.symbol)) {
    path = 'candles';
    query = { symbol: params.symbol, interval: '1d', count: 30, adjusted: false };
  }
  else if (kind === 'calendar') path = 'market-calendar/KR';
  else if (kind === 'kospi') { path = 'market-indicators/KOSPI/candles'; query = { interval: '1d', count: 10 }; }
  else throw Error('허용되지 않은 잔고·시세 조회입니다.');
  const data = await transport.request('/api/v1/' + path + '?' + new URLSearchParams(query), {
    method: 'GET', headers: { authorization: 'Bearer ' + token, ...(scoped ? { 'X-Tossinvest-Account': String(account) } : {}) },
  });
  if (!data || !Object.hasOwn(data, 'result')) throw Error('증권사 조회 응답을 확인해 주세요.');
  return data.result;
}
