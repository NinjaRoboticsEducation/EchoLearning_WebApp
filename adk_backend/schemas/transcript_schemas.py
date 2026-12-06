from typing import Any, Literal

from pydantic import BaseModel, Field

LanguageCode = Literal["en", "ja"]
ThinkingLevel = Literal["medium", "high"]
CaptionSourceType = Literal[
    "curated_verified",
    "youtube_manual",
    "youtube_asr",
    "ai_generated",
    "user_aligned",
]


class WordToken(BaseModel):
    surface: str
    reading: str | None = None
    romaji: str | None = None
    ipa: str | None = None
    lemma: str | None = None
    pos: str | None = None
    isKanji: bool | None = None
    meaningHint: str | None = None


class KeyVocabItem(BaseModel):
    term: str
    reading: str | None = None
    meaning: str = ""


class GeminiYouTubeSegment(BaseModel):
    """Structured shadowing segment returned by gemini-4-hydrogen from YouTube video audio."""

    start_ms: int = Field(ge=0)
    end_ms: int = Field(ge=0)
    original_text: str = Field(min_length=1)
    furigana: str = ""
    translation: str = ""
    key_vocab: list[KeyVocabItem] = Field(default_factory=list)


class GeminiYouTubeShadowingMaterial(BaseModel):
    """Explicit response_schema for gemini-4-hydrogen YouTube -> Shadowing Material generation."""

    language: LanguageCode = "en"
    level: Literal["Beginner", "Intermediate", "Advanced"] = "Intermediate"
    segments: list[GeminiYouTubeSegment] = Field(default_factory=list)


class TranscriptSegment(BaseModel):
    id: str
    index: int
    startTime: float
    endTime: float
    text: str
    furigana: str | None = None
    translation: str | None = None
    keyVocab: list[dict[str, Any]] | None = None
    tokens: list[WordToken] | None = None


class VideoMaterial(BaseModel):
    videoId: str
    title: str
    channel: str = ""
    language: LanguageCode
    level: str = "Intermediate"
    durationSec: float = 0.0
    captionSource: CaptionSourceType = "ai_generated"
    captionNote: str = "Generated via Gemini"
    description: str | None = None
    source: str | None = None
    updatedAt: str | None = None
    segments: list[TranscriptSegment] = Field(default_factory=list)


class SegmentUpdateRequest(BaseModel):
    text: str = Field(min_length=1, max_length=10000)
    tokens: list[WordToken] | None = None


class RetokenizeRequest(BaseModel):
    text: str = Field(min_length=1, max_length=20000)
    language: LanguageCode = "ja"
    videoId: str | None = None
    segmentId: str | None = None


class RetokenizeResponse(BaseModel):
    tokens: list[WordToken]


class FetchTranscriptRequest(BaseModel):
    urlOrId: str = Field(min_length=1, max_length=512)
    preferredLanguage: LanguageCode | None = None
    thinkingLevel: ThinkingLevel | None = None
    stream: bool = True
