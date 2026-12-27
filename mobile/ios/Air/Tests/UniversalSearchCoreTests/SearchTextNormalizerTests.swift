import Testing
import UniversalSearchCore

@Suite("Universal Search text normalization")
struct SearchTextNormalizerTests {
    @Test
    func `normalizes case width diacritics and punctuation`() {
        let text = SearchTextNormalizer.normalize("  HéLLo—ＷＯＲＬＤ  ")

        #expect(text.phraseAlternatives == ["hello world"])
        #expect(text.terms.map(\.alternatives) == [["hello"], ["world"]])
    }

    @Test(arguments: [
        ("Грам", "gram"), ("Щука", "shchuka"), ("майкрософт", "maykrosoft"), ("ёж", "ezh"), ("хитьё", "khite"),
        ("цыпа", "tsypa"), ("объявление", "obyavlenie"), ("ґєіїў", "gyeiyiu"), ("эюя", "eyuya"), ("Чаша", "chasha"),
    ])
    func `spells Cyrillic words in Latin letters`(word: String, latin: String) {
        #expect(SearchTextNormalizer.normalize(word).terms.first?.alternatives.last == latin)
    }

    @Test
    func `a decomposed letter is spelled like the composed one`() {
        #expect(SearchTextNormalizer.normalize("маи\u{306}крософт") == SearchTextNormalizer.normalize("майкрософт"))
    }

    @Test
    func `characters outside the table stay as they are`() {
        #expect(SearchTextNormalizer.normalize("中文 تتر").terms.map(\.alternatives) == [["中文"], ["تتر"]])
    }

    @Test
    func `the tugrik sign reads as a T`() {
        #expect(SearchTextNormalizer.normalize("USD₮0").phraseAlternatives == ["usdt0"])
    }

    @Test
    func `preserves punctuation in identifiers`() {
        #expect(SearchTextNormalizer.normalizeIdentifier(" Alice.TON ") == "alice.ton")
    }

    @Test(arguments: [("foo-bar", false), ("foo bar", true), ("foo-bar !", false), ("!!!", false), (" foo  ", false)])
    func `only whitespace between words makes a query multiword`(query: String, isMultiword: Bool) {
        #expect(UniversalSearchQuery(query).isMultiword == isMultiword)
    }

    @Test
    func `punctuation alone is still a query`() {
        #expect(!UniversalSearchQuery("!!!").isEmpty)
        #expect(UniversalSearchQuery("  \n").isEmpty)
    }
}
