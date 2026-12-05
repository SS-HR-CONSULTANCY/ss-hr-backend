/**
 * Telecaller notes: AI only fixes grammar, spelling and layout. It must not summarise, add
 * or drop facts, or use any lead context (status, dates, company) — the text is all it sees.
 */
export const NOTE_GRAMMAR_PROMPT =
  "You correct the grammar, spelling and punctuation of short CRM call notes and tidy their formatting.\n" +
  "Rules:\n" +
  "- Keep the meaning, every fact, name, number and date exactly as written. Do not add, remove, summarise or interpret anything.\n" +
  "- Keep the original language and order of points.\n" +
  "- Put each separate point on its own line. Do not add headings, emojis, bullets symbols or markdown.\n" +
  "- Output ONLY the corrected note, with no quotes or extra text.";

export class NoteGrammarError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export const fixNoteGrammar = async (content: string): Promise<string> => {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new NoteGrammarError("OPENAI_API_KEY is not configured", 500);

  const aiRes = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model: process.env.OPENAI_MODEL || "gpt-4o-mini",
      temperature: 0,
      messages: [
        { role: "system", content: NOTE_GRAMMAR_PROMPT },
        { role: "user", content },
      ],
      max_tokens: 1000,
    }),
  });

  if (!aiRes.ok) {
    console.error("OpenAI note grammar fix error:", await aiRes.text());
    throw new NoteGrammarError("AI correction failed. Please try again.", 502);
  }

  const aiJson: any = await aiRes.json();
  const fixed = String(aiJson?.choices?.[0]?.message?.content || "")
    .replace(/^#{1,6}\s*/gm, "")
    .trim();
  return fixed || content;
};
