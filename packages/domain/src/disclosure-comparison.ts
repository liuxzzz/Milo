export type ComparisonBasis = "quarter" | "year";

const yearOverYear =
  /同比|年同比|上年同期|去年同期|去年同(?:一)?季(?:度)?|上年同(?:一)?季(?:度)?|一年前同期|\b(?:yoy|y\/y|y-o-y|year[- ](?:over|on|to)[- ]year|year[- ]ago (?:quarter|period)|prior[- ]year (?:quarter|period)|a year earlier|same (?:quarter|period)(?: (?:of|in))?(?: the)? (?:previous|prior|last) year|(?:quarter|period) (?:a|one) year ago|a year ago)\b/giu;
const quarterOverQuarter =
  /环比|環比|较上(?:一|个)?季|(?:相比(?:于)?|对比|相较(?:于)?|与|和|比|跟|较)\s*(?:前|上)(?:一|个)?季(?:度)?|上(?:一|个)?季(?:度)?(?:相比|对比)|上一季度对比|\b(?:qoq|q\/q|q-o-q|quarter[- ](?:over|on|to)[- ]quarter|sequential(?:ly)?|(?:compared (?:with|to)|relative to|versus|vs\.?|from|than) (?:the )?(?:last|prior|previous|preceding) quarter|prior[- ]quarter comparison)\b/giu;

/** Read only explicit comparisons. Each filing source chooses its own default and qualifying periods. */
export function readComparisonBasis(question: string): {
  bases: ComparisonBasis[];
  remainder: string;
} {
  const withoutYear = question.replace(yearOverYear, " ");
  const remainder = withoutYear.replace(quarterOverQuarter, " ");
  const bases: ComparisonBasis[] = [];
  if (remainder !== withoutYear) {
    bases.push("quarter");
  }
  if (withoutYear !== question) {
    bases.push("year");
  }
  return { bases, remainder };
}
