import { describe, expect, it } from "vitest";

import { classifyNewsTopic, newsGroupForMembers, voteNewsTopic } from "./topic";
import { newsItem } from "./testing/enrich-fixtures";

describe("classifyNewsTopic", () => {
  it("classifies the international subtopics", () => {
    expect(
      classifyNewsTopic({
        title: "Stock market falls as inflation climbs",
        group: "international",
      }),
    ).toBe("business");
    expect(
      classifyNewsTopic({
        title: "Nepal beat India in the cricket final",
        group: "international",
      }),
    ).toBe("sports");
    expect(
      classifyNewsTopic({
        title: "Hospital reports dengue outbreak in the city",
        group: "international",
      }),
    ).toBe("health");
    expect(
      classifyNewsTopic({
        title: "Prime minister announces election date",
        group: "international",
      }),
    ).toBe("politics");
    expect(
      classifyNewsTopic({
        title: "Ceasefire holds as troops leave the border",
        group: "international",
      }),
    ).toBe("war");
    expect(
      classifyNewsTopic({
        title: "OpenAI releases a new large language model",
        group: "international",
      }),
    ).toBe("ai_tech");
  });

  it("classifies Nepali subtopics from Devanagari headlines", () => {
    expect(
      classifyNewsTopic({
        title: "काठमाडौंमा डेंगुका बिरामी बढे",
        group: "nepali",
      }),
    ).toBe("health");
    expect(
      classifyNewsTopic({
        title: "संसदमा बजेट पारित",
        group: "nepali",
      }),
    ).toBe("business");
    expect(
      classifyNewsTopic({
        title: "नेपालले क्रिकेटमा जित हासिल गर्‍यो",
        group: "nepali",
      }),
    ).toBe("sports");
    expect(
      classifyNewsTopic({
        title: "विश्वविद्यालय परीक्षा नतिजा सार्वजनिक",
        group: "nepali",
      }),
    ).toBe("education");
  });

  it("falls back to the section hint when it maps to an allowed subtopic, then other", () => {
    expect(
      classifyNewsTopic({
        title: "A quiet morning in the valley",
        group: "international",
        categoryHint: "business",
      }),
    ).toBe("business");
    // Education is not an international subtopic, so it falls to Other.
    expect(
      classifyNewsTopic({
        title: "A quiet morning in the valley",
        group: "international",
        categoryHint: "science",
      }),
    ).toBe("other");
    expect(classifyNewsTopic({ title: "A quiet morning", group: "nepali" })).toBe("other");
  });

  it("never matches a Latin keyword inside a longer word", () => {
    expect(
      classifyNewsTopic({
        title: "Chair said the plan would decide",
        group: "international",
        categoryHint: "business",
      }),
    ).toBe("business");
  });
});

describe("news group assignment", () => {
  it("puts a story in NEPALI NEWS when any member is Nepali or from a Nepali source", () => {
    const nepali = newsItem({ title: "काठमाडौंमा वर्षा", language: "ne" });
    const english = newsItem({ title: "Weather in the valley" });

    expect(newsGroupForMembers([english, nepali])).toBe("nepali");
    expect(
      newsGroupForMembers([
        { language: "en", categoryHint: "nepal", sourceKey: "khabarhub-en" },
      ]),
    ).toBe("nepali");
    expect(
      newsGroupForMembers([{ language: "en", categoryHint: "world", sourceKey: "bbc-world" }]),
    ).toBe("international");
  });

  it("votes the lead topic on ties", () => {
    const members = [
      {
        language: "en" as const,
        categoryHint: null,
        sourceKey: "a",
        title: "Nepal and India sign power trade agreement",
        summary: null,
      },
    ];
    expect(voteNewsTopic(members, "international", members[0]!.title, null, null)).toBe("other");
  });
});
