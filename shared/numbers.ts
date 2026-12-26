import { PHRASES } from "./phrases";

// 1-50. The first thirty are the spoken counts in phrases.ts, without the "!".
export const NUMBERS = [
  ...Array.from({ length: 30 }, (_, i) => PHRASES["hi-IN"][`n${i + 1}`].replace("!", "")),
  ..."इकतीस बत्तीस तैंतीस चौंतीस पैंतीस छत्तीस सैंतीस अड़तीस उनतालीस चालीस".split(" "),
  ..."इकतालीस बयालीस तैंतालीस चौवालीस पैंतालीस छियालीस सैंतालीस अड़तालीस उनचास पचास".split(" "),
];
