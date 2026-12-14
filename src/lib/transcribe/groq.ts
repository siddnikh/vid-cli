import { openaiCompatible } from "./openai";

export default openaiCompatible({
  name: "groq",
  service: "Groq",
  envKey: "GROQ_API_KEY",
  baseEnv: "VID_GROQ_BASE_URL",
  base: "https://api.groq.com/openai/v1",
  model: "whisper-large-v3-turbo",
  maxMB: 25,
  description: "Groq whisper-large-v3-turbo (cloud, very fast and cheap)",
});
