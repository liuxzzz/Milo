const stockAccount = /^(?:fund_key|rzrq_fund_key|manual_id):\S/u;
const whitespace = /\s+/gu;

function normalized(value: string | null) {
  return (
    value?.normalize("NFKC").trim().replace(whitespace, " ").toUpperCase() ?? ""
  );
}

// Listings of the same company share its filing source, including Taiwan shares and US ADSs.
const directory = [
  {
    issuer: {
      source: "smic",
      issuerId: "688981",
      name: "中芯国际（沪 688981 / 港 00981）",
    },
    names: [
      "中芯国际",
      "中芯國際",
      "中芯国际集成电路制造有限公司",
      "中芯國際集成電路製造有限公司",
      "SMIC",
      "SEMICONDUCTOR MANUFACTURING INTERNATIONAL CORPORATION",
    ],
    listings: [
      {
        symbols: ["688981"],
        markets: ["SH", "SS", "SSE", "SHSE", "XSHG"],
        currency: "CNY",
      },
      {
        symbols: ["00981", "0981", "981"],
        markets: ["HK", "HKEX", "SEHK", "XHKG"],
        currency: "HKD",
      },
    ],
  },
  {
    issuer: { source: "sec", issuerId: "0001046179", name: "台积电（TSM）" },
    names: [
      "台积电",
      "台積電",
      "台湾积体电路制造股份有限公司",
      "台灣積體電路製造股份有限公司",
      "臺灣積體電路製造股份有限公司",
      "TSMC",
      "TAIWAN SEMICONDUCTOR MANUFACTURING COMPANY LIMITED",
      "TAIWAN SEMICONDUCTOR MANUFACTURING COMPANY",
      "TAIWAN SEMICONDUCTOR MANUFACTURING CO LTD",
    ],
    listings: [
      { symbols: ["TSM"], markets: ["NYSE", "XNYS", "US"], currency: "USD" },
      { symbols: ["2330"], markets: ["TW", "TWSE", "XTAI"], currency: "TWD" },
    ],
  },
  {
    issuer: { source: "sec", issuerId: "0001045810", name: "英伟达（NVDA）" },
    names: [
      "英伟达",
      "英偉達",
      "輝達",
      "辉达",
      "NVIDIA",
      "NVIDIA CORP",
      "NVIDIA CORP.",
      "NVIDIA CORPORATION",
    ],
    listings: [
      { symbols: ["NVDA"], markets: ["NASDAQ", "XNAS", "US"], currency: "USD" },
    ],
  },
  {
    issuer: { source: "sec", issuerId: "0000320193", name: "苹果（AAPL）" },
    names: [
      "苹果",
      "蘋果",
      "苹果公司",
      "蘋果公司",
      "APPLE",
      "APPLE INC.",
      "APPLE INC",
    ],
    listings: [
      { symbols: ["AAPL"], markets: ["NASDAQ", "XNAS", "US"], currency: "USD" },
    ],
  },
] as const;

export type SupportedIssuer = (typeof directory)[number]["issuer"];
export const supportedIssuers: readonly SupportedIssuer[] = directory.map(
  ({ issuer }) => issuer
);

export function issuerName({
  source,
  issuerId,
}: {
  source: SupportedIssuer["source"];
  issuerId: string;
}) {
  return (
    supportedIssuers.find(
      (item) => item.source === source && item.issuerId === issuerId
    )?.name ?? (source === "sec" ? `CIK ${issuerId}` : issuerId)
  );
}

type Listing = (typeof directory)[number]["listings"][number];
function hasMarket(symbol: string, listing: Listing) {
  return listing.symbols.some((code) =>
    listing.markets.some(
      (market) =>
        symbol === `${code}.${market}` ||
        symbol === `${market}:${code}` ||
        symbol === `${market}.${code}` ||
        ((market === "SH" || market === "HK" || market === "TW") &&
          symbol === market + code)
    )
  );
}

/** Match the imported security, using account identity only for its stock/fund query group. */
export function matchHoldingIssuer(
  account: {
    externalId: string;
    currency?: string | null;
    holdingsImported?: boolean;
  },
  holding: { symbol: string; name: string | null; currency: string | null }
): SupportedIssuer | null {
  if (
    !stockAccount.test(account.externalId) ||
    account.holdingsImported === false
  ) {
    return null;
  }
  const symbol = normalized(holding.symbol);
  const name = normalized(holding.name);
  const quoteCurrency = normalized(holding.currency);
  const matchesListing = (listing: Listing) => {
    if (quoteCurrency && quoteCurrency !== listing.currency) {
      return false;
    }
    if (hasMarket(symbol, listing)) {
      return true;
    }
    return (
      listing.symbols.some((code) => code === symbol) &&
      Boolean(name || quoteCurrency)
    );
  };
  return (
    directory.find(
      ({ names, listings }) =>
        (!name || names.some((alias) => alias === name)) &&
        listings.some(matchesListing)
    )?.issuer ?? null
  );
}

const aliases = new Map<string, SupportedIssuer>();
for (const { issuer, names } of directory) {
  for (const name of names) {
    aliases.set(name, issuer);
  }
}

const latinWord = String.raw`[\p{Script=Latin}\p{M}\p{N}_]`;
const latinName = /^[A-Z]/u;
const regexSpecial = /[.*+?^${}()|[\]\\]/gu;
const namePattern = new RegExp(
  [...aliases.keys()]
    .sort((a, b) => b.length - a.length)
    .map((name) => {
      const literal = name.replace(regexSpecial, "\\$&");
      return latinName.test(name)
        ? `(?<!${latinWord})${literal}(?!${latinWord})`
        : literal;
    })
    .join("|"),
  "giu"
);
const listingToken =
  /[\p{Script=Latin}\p{M}\p{N}_]+(?:[.:][\p{Script=Latin}\p{M}\p{N}_]+)*/gu;
const chineseMarket = /(?<market>港股?|沪股?|滬股?|台股|臺股)\s*(?<code>\d+)/gu;
const marketSeparator = /[.:]/u;
const knownCodes = new Set<string>(
  directory.flatMap(({ listings }) =>
    listings.flatMap(({ symbols }) => [...symbols])
  )
);
const upperTicker = /^[A-Z]+$/u;
const ambiguousApple = /^(?:APPLE|苹果|蘋果)$/u;
const companyContext =
  /财报|財報|季报|季報|年报|年報|营收|營收|收入|营业|净利|淨利|利润|利潤|毛利|现金流|現金流|每股|回购|市盈率|股价|股價|股票|披露|\b(?:earnings|filings?|revenue|profit|margins?|cash flow|shares?|stock|dividends?|quarterly results|annual report)\b/iu;
// Delimit detected issuers so a comparison with an unlisted company stays manual.
const mention = "◆";
const joiner = String.raw`(?:与|與|及|和|跟|对比|對比|、|\b(?:vs|versus|and|against|with)\b\.?)`;
const precedingPeer =
  /(?:与|與|及|和|跟|、|\b(?:vs|versus|and|against|with)\b\.?)\s*$/iu;
const followingPeer = new RegExp(`^\\s*${joiner}\\s*`, "iu");
const comparisonPeriod =
  /^(?:上(?:一|个|個)?[季期年月]|前[季期年月]|去[年季]|过往|过去|過去|\d|(?:the )?(?:last|prior|previous|preceding|same|fiscal|q[1-4]|fy\d*)\b)/iu;
const compare =
  /比较|比較|对比|對比|相比|相較|相较|\b(?:compare[ds]?|comparison|versus|vs|against|contrast)\b/iu;
const otherPossessor =
  /(?:[和与與及跟、]|\b(?:to|and|with|against|versus|vs)\b\.?)\s*(?<peer>[\p{L}\p{N}.-]{1,40})(?:的(?:收[益入]|[毛净淨]利|财报|財報|营收|營收|现金流|現金流)|['’]s\b)/giu;

/** Match the entire owner-supplied company name or ticker in an explicit mandate command. */
export function namedIssuer(name: string): SupportedIssuer | null {
  const value = normalized(name);
  return (
    aliases.get(value) ??
    directory.find(({ listings }) =>
      listings.some(
        (listing) =>
          listing.symbols.some((symbol) => value === symbol) ||
          hasMarket(value, listing)
      )
    )?.issuer ??
    null
  );
}

function hasUnresolvedPeer(marked: string) {
  if (compare.test(marked)) {
    for (const peer of marked.matchAll(otherPossessor)) {
      if (!comparisonPeriod.test(peer.groups?.peer ?? "")) {
        return true;
      }
    }
  }
  const words = marked.split(mention);
  return words.some((part, index) => {
    const link = followingPeer.exec(part);
    if (index > 0 && link) {
      const peer = part.slice(link[0].length).trim();
      return peer.length > 0 && !comparisonPeriod.test(peer);
    }
    return index < words.length - 1 && precedingPeer.test(part);
  });
}
const instrument =
  /(?:主题|主題|杠杆|槓桿|反向)?ETF\b|\b(?:ETP|leveraged|inverse)\b/iu;

export function matchQuestionIssuer(question: string): SupportedIssuer | null {
  const text = question.normalize("NFKC").trim().replace(whitespace, " ");
  if (!text || text.includes(mention) || instrument.test(text)) {
    return null;
  }
  const issuers = new Set<SupportedIssuer>();
  const mark = (issuer: SupportedIssuer) => {
    issuers.add(issuer);
    return mention;
  };
  const markets = text.replace(
    chineseMarket,
    (_, market: string, code: string) => {
      if (market.startsWith("港")) {
        return `HK:${code}`;
      }
      return `${market.startsWith("沪") || market.startsWith("滬") ? "SH" : "TW"}:${code}`;
    }
  );
  let conflictingMarket = false;
  const tickers = markets.replace(listingToken, (token) => {
    const qualified = token.toUpperCase();
    const match = directory.find(({ listings }) =>
      listings.some(
        (listing) =>
          hasMarket(qualified, listing) ||
          (upperTicker.test(token) &&
            listing.symbols.some((code) => code === token))
      )
    );
    if (match) {
      return mark(match.issuer);
    }
    const parts = qualified.split(marketSeparator);
    if (
      parts.length > 1 &&
      parts.some((part) => knownCodes.has(part) || aliases.has(part))
    ) {
      conflictingMarket = true;
    }
    return token;
  });
  const marked = tickers.replace(namePattern, (raw: string) => {
    const name = raw.toUpperCase();
    const issuer = aliases.get(name);
    return issuer && (!ambiguousApple.test(name) || companyContext.test(text))
      ? mark(issuer)
      : raw;
  });
  const [candidate] = issuers;
  return issuers.size === 1 && !conflictingMarket && !hasUnresolvedPeer(marked)
    ? (candidate ?? null)
    : null;
}
