import { type NextRequest, NextResponse } from "next/server"

interface CodeSuggestionRequest {
  fileContent: string
  cursorLine: number
  cursorColumn: number
  suggestionType: string
  fileName?: string
}

interface CodeContext {
  language: string
  framework: string
  beforeContext: string
  currentLine: string
  afterContext: string
  cursorPosition: { line: number; column: number }
  isInFunction: boolean
  isInClass: boolean
  isAfterComment: boolean
  incompletePatterns: string[]
}

export async function POST(request: NextRequest) {
  try {
    const body: CodeSuggestionRequest = await request.json()
    const { fileContent, cursorLine, cursorColumn, suggestionType, fileName } = body

    // Validate input
    if (typeof fileContent !== "string" || cursorLine < 0 || cursorColumn < 0 || !suggestionType) {
      return NextResponse.json({ error: "Invalid input parameters" }, { status: 400 })
    }

    // Analyze code context
    const context = analyzeCodeContext(fileContent, cursorLine, cursorColumn, fileName)

    // Build AI prompt
    const prompt = buildPrompt(context, suggestionType)

    // Call AI service (supports Groq, Gemini, OpenAI, or local Ollama)
    const suggestion = await generateSuggestion(prompt)

    return NextResponse.json({
      suggestion: suggestion || null,
      context,
      metadata: {
        language: context.language,
        framework: context.framework,
        position: context.cursorPosition,
        generatedAt: new Date().toISOString(),
      },
    })
  } catch (error: any) {
    console.error("Context analysis error:", error)
    return NextResponse.json({ error: "Internal server error", message: error.message }, { status: 500 })
  }
}

/**
 * Analyze the code context around the cursor position
 */
function analyzeCodeContext(content: string, line: number, column: number, fileName?: string): CodeContext {
  const lines = content.split("\n")
  const currentLine = lines[line] || ""

  // Get surrounding context (10 lines before and after)
  const contextRadius = 10
  const startLine = Math.max(0, line - contextRadius)
  const endLine = Math.min(lines.length, line + contextRadius)

  const beforeContext = lines.slice(startLine, line).join("\n")
  const afterContext = lines.slice(line + 1, endLine).join("\n")

  // Detect language and framework
  const language = detectLanguage(content, fileName)
  const framework = detectFramework(content)

  // Analyze code patterns
  const isInFunction = detectInFunction(lines, line)
  const isInClass = detectInClass(lines, line)
  const isAfterComment = detectAfterComment(currentLine, column)
  const incompletePatterns = detectIncompletePatterns(currentLine, column)

  return {
    language,
    framework,
    beforeContext,
    currentLine,
    afterContext,
    cursorPosition: { line, column },
    isInFunction,
    isInClass,
    isAfterComment,
    incompletePatterns,
  }
}

/**
 * Build AI prompt based on context
 */
function buildPrompt(context: CodeContext, suggestionType: string): string {
  return `You are an expert code completion engine for ${context.language}.
Generate inline code completion for the cursor position marked by |CURSOR|.

File Context:
Language: ${context.language}
Framework: ${context.framework}

Code before cursor:
${context.beforeContext}
${context.currentLine.substring(0, context.cursorPosition.column)}|CURSOR|${context.currentLine.substring(context.cursorPosition.column)}
Code after cursor:
${context.afterContext}

CRITICAL RULES:
1. Return ONLY the exact code characters to insert right at |CURSOR|.
2. Do NOT repeat code that already appears before or after |CURSOR|.
3. Do NOT include markdown code blocks (no \`\`\`).
4. Do NOT include explanations, greetings, or conversational text.
5. If no completion makes sense, return nothing.`
}

/**
 * Clean raw AI response for inline insertion
 */
function cleanCode(raw: string): string {
  let cleaned = raw.trim()

  // Remove markdown code fences if wrapped in ```lang ... ```
  if (cleaned.includes("```")) {
    const match = cleaned.match(/```(?:[a-zA-Z0-9_\-+]*\n)?([\s\S]*?)```/)
    cleaned = match ? match[1].trim() : cleaned.replace(/```/g, "").trim()
  }

  // Remove cursor marker tokens if any
  cleaned = cleaned.replace(/\|CURSOR\|/g, "").trim()

  return cleaned
}

/**
 * Generate suggestion using multi-provider AI service
 * Priority: Groq -> Gemini -> OpenAI -> Local Ollama
 */
async function generateSuggestion(prompt: string): Promise<string | null> {
  const systemPrompt =
    "You are an expert inline code completion assistant. Output ONLY the raw code snippet to be inserted at the cursor. Do NOT wrap in markdown fences (```). Do NOT include explanations."

  // 1. Try Groq (Ultra-fast, generous free tier, ideal for code completion)
  if (process.env.GROQ_API_KEY) {
    try {
      const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
        },
        body: JSON.stringify({
          model: "llama-3.3-70b-versatile",
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: prompt },
          ],
          temperature: 0.2,
          max_tokens: 250,
        }),
        signal: AbortSignal.timeout(6000),
      })

      if (response.ok) {
        const data = await response.json()
        const text = data.choices?.[0]?.message?.content
        if (text) {
          const cleaned = cleanCode(text)
          if (cleaned) return cleaned
        }
      } else {
        console.warn("Groq API returned error status:", response.status)
      }
    } catch (error) {
      console.error("Groq suggestion error:", error)
    }
  }

  // 2. Try Google Gemini (Free tier available via Google AI Studio)
  const geminiApiKey = process.env.GEMINI_API_KEY || process.env.GEMINI_APIKEY || process.env.geminiapikey
  if (geminiApiKey) {
    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${geminiApiKey}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [
              {
                parts: [{ text: `${systemPrompt}\n\nTask:\n${prompt}` }],
              },
            ],
            generationConfig: {
              temperature: 0.2,
              maxOutputTokens: 250,
            },
          }),
          signal: AbortSignal.timeout(8000),
        }
      )

      if (response.ok) {
        const data = await response.json()
        const text = data.candidates?.[0]?.content?.parts?.[0]?.text
        if (text) {
          const cleaned = cleanCode(text)
          if (cleaned) return cleaned
        }
      } else {
        const errorText = await response.text().catch(() => "")
        console.warn("Gemini API returned error status:", response.status, errorText)
      }
    } catch (error) {
      console.error("Gemini suggestion error:", error)
    }
  }

  // 3. Try OpenAI
  if (process.env.OPENAI_API_KEY) {
    try {
      const response = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
        },
        body: JSON.stringify({
          model: "gpt-4o-mini",
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: prompt },
          ],
          temperature: 0.2,
          max_tokens: 250,
        }),
        signal: AbortSignal.timeout(6000),
      })

      if (response.ok) {
        const data = await response.json()
        const text = data.choices?.[0]?.message?.content
        if (text) {
          const cleaned = cleanCode(text)
          if (cleaned) return cleaned
        }
      } else {
        console.warn("OpenAI API returned error status:", response.status)
      }
    } catch (error) {
      console.error("OpenAI suggestion error:", error)
    }
  }

  // 4. Try Local Ollama (Local development fallback)
  try {
    const ollamaUrl = process.env.OLLAMA_URL || "http://localhost:11434"
    const response = await fetch(`${ollamaUrl}/api/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "codellama:latest",
        prompt: `${systemPrompt}\n\n${prompt}`,
        stream: false,
        options: {
          temperature: 0.3,
          max_tokens: 250,
        },
      }),
      signal: AbortSignal.timeout(2500),
    })

    if (response.ok) {
      const data = await response.json()
      if (data.response) {
        const cleaned = cleanCode(data.response)
        if (cleaned) return cleaned
      }
    }
  } catch (error) {
    // Ollama is offline or not installed; silent fallback
  }

  // If all services are offline or not configured, return null (never return error text as code)
  return null
}

// Helper functions for code analysis
function detectLanguage(content: string, fileName?: string): string {
  if (fileName) {
    const ext = fileName.split(".").pop()?.toLowerCase()
    const extMap: Record<string, string> = {
      ts: "TypeScript",
      tsx: "TypeScript",
      js: "JavaScript",
      jsx: "JavaScript",
      py: "Python",
      java: "Java",
      go: "Go",
      rs: "Rust",
      php: "PHP",
      cpp: "C++",
      cc: "C++",
      cxx: "C++",
      hpp: "C++",
      h: "C/C++",
      c: "C",
      cs: "C#",
      html: "HTML",
      css: "CSS",
      json: "JSON",
      sql: "SQL",
      rb: "Ruby",
      swift: "Swift",
      kt: "Kotlin",
      sh: "Bash",
      bash: "Bash",
    }
    if (ext && extMap[ext]) return extMap[ext]
  }

  // Content-based detection
  if (content.includes("#include <") || content.includes("using namespace std")) return "C++"
  if (content.includes("public static void main") || content.includes("System.out.println")) return "Java"
  if (content.includes("interface ") || content.includes(": string")) return "TypeScript"
  if (content.includes("def ") || content.includes("import ")) return "Python"
  if (content.includes("func ") || content.includes("package ")) return "Go"

  return "JavaScript"
}

function detectFramework(content: string): string {
  if (content.includes("import React") || content.includes("useState")) return "React"
  if (content.includes("import Vue") || content.includes("<template>")) return "Vue"
  if (content.includes("@angular/") || content.includes("@Component")) return "Angular"
  if (content.includes("next/") || content.includes("getServerSideProps")) return "Next.js"

  return "None"
}

function detectInFunction(lines: string[], currentLine: number): boolean {
  for (let i = currentLine - 1; i >= 0; i--) {
    const line = lines[i]
    if (line?.match(/^\s*(function|def|const\s+\w+\s*=|let\s+\w+\s*=)/)) return true
    if (line?.match(/^\s*}/)) break
  }
  return false
}

function detectInClass(lines: string[], currentLine: number): boolean {
  for (let i = currentLine - 1; i >= 0; i--) {
    const line = lines[i]
    if (line?.match(/^\s*(class|interface)\s+/)) return true
  }
  return false
}

function detectAfterComment(line: string, column: number): boolean {
  const beforeCursor = line.substring(0, column)
  return /\/\/.*$/.test(beforeCursor) || /#.*$/.test(beforeCursor)
}

function detectIncompletePatterns(line: string, column: number): string[] {
  const beforeCursor = line.substring(0, column)
  const patterns: string[] = []

  if (/^\s*(if|while|for)\s*\($/.test(beforeCursor.trim())) patterns.push("conditional")
  if (/^\s*(function|def)\s*$/.test(beforeCursor.trim())) patterns.push("function")
  if (/\{\s*$/.test(beforeCursor)) patterns.push("object")
  if (/\[\s*$/.test(beforeCursor)) patterns.push("array")
  if (/=\s*$/.test(beforeCursor)) patterns.push("assignment")
  if (/\.\s*$/.test(beforeCursor)) patterns.push("method-call")

  return patterns
}

function getLastNonEmptyLine(lines: string[], currentLine: number): string {
  for (let i = currentLine - 1; i >= 0; i--) {
    const line = lines[i]
    if (line.trim() !== "") return line
  }
  return ""
}
