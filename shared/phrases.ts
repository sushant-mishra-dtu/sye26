import type { Lang, PhraseId } from "./types";

// Every line the app can ask the server to speak. The server looks the text up by id,
// so nobody can use it to speak text of their own.
const hiNumbers = ("एक दो तीन चार पाँच छह सात आठ नौ दस ग्यारह बारह तेरह चौदह पंद्रह सोलह सत्रह अठारह उन्नीस बीस " +
  "इक्कीस बाईस तेईस चौबीस पच्चीस छब्बीस सत्ताईस अट्ठाईस उनतीस तीस").split(" ");

export const PHRASES: Record<Lang, Record<PhraseId, string>> = {
  "hi-IN": {
    ...Object.fromEntries(hiNumbers.map((w, i) => [`n${i + 1}`, `${w}!`])),
    start: "नमस्कार दोस्तों! मैदान तैयार है, खिलाड़ी तैयार है, और ये शुरू होता है मुकाबला!",
    four: "और ये लगा चौका!",
    six: "छक्का! गेंद सीधे स्टेडियम के बाहर!",
    deep: "क्या गहराई है, कमाल!",
    shallow: "थोड़ा और नीचे!",
    fast: "रफ़्तार देखिए!",
    slow: "हार नहीं माननी!",
    last3: "बस तीन और!",
    last: "आख़िरी गेंद!",
    done: "और मैच जीत लिया! क्या शानदार पारी!",
    lean: "छाती ऊपर रखिए!",
    knees: "घुटने बाहर की ओर!",
    drop: "आराम से नीचे जाइए!",
    lost: "कैमरे में पूरा शरीर दिखाइए!",
  },
};
