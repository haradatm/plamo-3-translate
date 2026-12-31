"""Supported language definitions for PLaMo 3 Translate."""

from __future__ import annotations

from dataclasses import asdict, dataclass


@dataclass(frozen=True)
class LanguageOption:
    code: str
    label: str
    english_name: str
    source_supported: bool = True
    target_supported: bool = True


# Matches the 54 items in translate.preferredai.jp/translate/ plus ja-easy (やさしい日本語)
LANGUAGES: list[LanguageOption] = [
    LanguageOption("auto", "自動判定", "Auto-detect", source_supported=True, target_supported=True),
    LanguageOption("ja", "日本語", "Japanese"),
    LanguageOption("ja-easy", "やさしい日本語", "Easy Japanese", source_supported=False, target_supported=True),
    LanguageOption("en", "英語", "English"),
    LanguageOption("zh-hans", "中国語（簡体字）", "Chinese (Simplified)"),
    LanguageOption("zh-hant", "中国語（繁体字）", "Chinese (Traditional)"),
    LanguageOption("ko", "韓国語", "Korean"),
    LanguageOption("az", "アゼルバイジャン語", "Azerbaijani"),
    LanguageOption("ar", "アラビア語", "Arabic"),
    LanguageOption("hy", "アルメニア語", "Armenian"),
    LanguageOption("it", "イタリア語", "Italian"),
    LanguageOption("id", "インドネシア語", "Indonesian"),
    LanguageOption("uz", "ウズベク語", "Uzbek"),
    LanguageOption("ur", "ウルドゥー語", "Urdu"),
    LanguageOption("et", "エストニア語", "Estonian"),
    LanguageOption("nl", "オランダ語", "Dutch"),
    LanguageOption("kk", "カザフ語", "Kazakh"),
    LanguageOption("ca", "カタルーニャ語", "Catalan"),
    LanguageOption("gu", "グジャラート語", "Gujarati"),
    LanguageOption("km", "クメール語", "Khmer"),
    LanguageOption("hr", "クロアチア語", "Croatian"),
    LanguageOption("jv", "ジャワ語", "Javanese"),
    LanguageOption("ka", "ジョージア語", "Georgian"),
    LanguageOption("si", "シンハラ語", "Sinhala"),
    LanguageOption("es", "スペイン語", "Spanish"),
    LanguageOption("sk", "スロバキア語", "Slovak"),
    LanguageOption("sl", "スロベニア語", "Slovenian"),
    LanguageOption("sw", "スワヒリ語", "Swahili"),
    LanguageOption("ceb", "セブアノ語", "Cebuano"),
    LanguageOption("sr", "セルビア語", "Serbian"),
    LanguageOption("th", "タイ語", "Thai"),
    LanguageOption("tl", "タガログ語", "Tagalog"),
    LanguageOption("ta", "タミル語", "Tamil"),
    LanguageOption("te", "テルグ語", "Telugu"),
    LanguageOption("de", "ドイツ語", "German"),
    LanguageOption("ne", "ネパール語", "Nepali"),
    LanguageOption("eu", "バスク語", "Basque"),
    LanguageOption("hu", "ハンガリー語", "Hungarian"),
    LanguageOption("pa", "パンジャーブ語", "Punjabi"),
    LanguageOption("my", "ビルマ語", "Burmese"),
    LanguageOption("hi", "ヒンディー語", "Hindi"),
    LanguageOption("fr", "フランス語", "French"),
    LanguageOption("bg", "ブルガリア語", "Bulgarian"),
    LanguageOption("vi", "ベトナム語", "Vietnamese"),
    LanguageOption("he", "ヘブライ語", "Hebrew"),
    LanguageOption("be", "ベラルーシ語", "Belarusian"),
    LanguageOption("fa", "ペルシア語", "Persian"),
    LanguageOption("bn", "ベンガル語", "Bengali"),
    LanguageOption("pl", "ポーランド語", "Polish"),
    LanguageOption("mr", "マラーティー語", "Marathi"),
    LanguageOption("ml", "マラヤーラム語", "Malayalam"),
    LanguageOption("ms", "マレー語", "Malay"),
    LanguageOption("lv", "ラトビア語", "Latvia"),
    LanguageOption("lt", "リトアニア語", "Lithuanian"),
    LanguageOption("ru", "ロシア語", "Russian"),
]

LANGUAGE_BY_CODE: dict[str, LanguageOption] = {lang.code: lang for lang in LANGUAGES}


def get_languages_payload() -> list[dict[str, object]]:
    return [asdict(lang) for lang in LANGUAGES]
