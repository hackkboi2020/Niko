package com.niko.app

import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.concurrent.atomic.AtomicBoolean

class ApiException(private val msg: String, val status: Int = 0, val code: String = "") : Exception(msg) {
    override val message: String get() = msg
}

data class HealthInfo(
    val version: String,
    val provider: String,
    val backend: String,
    val model: String,
    val llmReachable: Boolean,
    val llmReady: Boolean,
    val llmDetail: String,
    val maxSessions: Int,
    val internetOn: Boolean,
    val sttConfigured: Boolean,
    val ttsConfigured: Boolean,
    val ttsEngine: String,
    val authRequired: Boolean,
    val searchProvider: String,
)

data class ToolSource(val title: String, val url: String)

data class HistoryItem(
    val id: Long,
    val role: String,
    val content: String,
    val mood: String,
    val createdAt: Long,
    val sources: List<ToolSource>,
)

data class MemoryStats(
    val messages: Int,
    val facts: Int,
    val summaries: Int,
    val devices: Int,
    val contextTokens: Int,
    val budgetTokens: Int,
    val unsummarized: Int,
)

data class FactItem(
    val id: Long,
    val text: String,
    val kind: String,
    val importance: Double,
    val useCount: Int,
)

data class SummaryItem(
    val id: Long,
    val level: Int,
    val content: String,
    val firstMessageId: Long,
    val lastMessageId: Long,
)

data class MemorySnapshot(
    val stats: MemoryStats,
    val facts: List<FactItem>,
    val summaries: List<SummaryItem>,
)

sealed class ChatEvent {
    data class Meta(val profile: String) : ChatEvent()
    data class Queued(val position: Int, val active: Int, val max: Int) : ChatEvent()
    data class Start(val waitedMs: Long) : ChatEvent()
    data class Token(val text: String) : ChatEvent()
    data class ToolStart(val id: String, val name: String, val display: String) : ChatEvent()
    data class ToolEnd(val id: String, val name: String, val ok: Boolean, val display: String, val sources: List<ToolSource>) : ChatEvent()
    data class Done(
        val reply: String,
        val mood: String,
        val latencyMs: Long,
        val model: String,
        val toolRounds: Int,
        val sources: List<ToolSource>,
        val compacted: Int,
    ) : ChatEvent()
    data class Failure(val message: String, val code: String) : ChatEvent()
}

object NikoApi {
    private const val JSON = "application/json; charset=utf-8"

    private fun enc(value: String): String = URLEncoder.encode(value, "UTF-8")

    private fun open(url: URL, method: String, headers: Map<String, String> = emptyMap(), connectMs: Int = 6000, readMs: Int = 20000): HttpURLConnection {
        val conn = (url.openConnection() as HttpURLConnection)
        conn.requestMethod = method
        conn.connectTimeout = connectMs
        conn.readTimeout = readMs
        conn.instanceFollowRedirects = false
        conn.setRequestProperty("accept", JSON)
        for ((k, v) in headers) if (v.isNotEmpty()) conn.setRequestProperty(k, v)
        return conn
    }

    private fun authHeaders(token: String, profile: String?): MutableMap<String, String> {
        val h = mutableMapOf<String, String>()
        if (token.isNotBlank()) h["x-niko-token"] = token.trim()
        if (profile != null) h["x-niko-profile"] = profile
        return h
    }

    private fun errorFrom(conn: HttpURLConnection, body: String?): ApiException {
        val status = conn.responseCode
        val raw = body ?: try {
            conn.errorStream?.bufferedReader()?.use { it.readText() }
        } catch (_: Exception) {
            null
        } ?: ""
        var message = "HTTP $status"
        var code = ""
        try {
            val obj = JSONObject(raw)
            if (obj.has("error")) message = obj.getString("error")
            if (obj.has("code")) code = obj.getString("code")
        } catch (_: Exception) {
            if (raw.isNotBlank()) message = raw.take(180)
        }
        if (status == 401 && code.isEmpty()) code = "unauthorized"
        return ApiException(message, status, code)
    }

    private fun readAll(conn: HttpURLConnection): String {
        return try {
            conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
        } catch (e: Exception) {
            throw errorFrom(conn, null)
        }
    }

    private fun requestJson(base: String, path: String, method: String, headers: Map<String, String>, body: JSONObject? = null, readMs: Int = 20000): JSONObject {
        val conn = open(URL(base + path), method, headers, readMs = readMs)
        if (body != null) {
            conn.doOutput = true
            conn.setRequestProperty("content-type", JSON)
            conn.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
        }
        val text = readAll(conn)
        val code = conn.responseCode
        conn.disconnect()
        if (code !in 200..299) throw ApiException("HTTP $code", code)
        return JSONObject(text)
    }

    fun health(base: String): HealthInfo {
        val conn = open(URL("$base/api/health"), "GET", emptyMap(), readMs = 5000)
        val text = readAll(conn)
        val code = conn.responseCode
        conn.disconnect()
        if (code !in 200..299) throw ApiException("HTTP $code", code)
        val j = JSONObject(text)
        val llm = j.optJSONObject("llm") ?: JSONObject()
        val conc = j.optJSONObject("concurrency") ?: JSONObject()
        val internet = j.optJSONObject("internet") ?: JSONObject()
        val stt = j.optJSONObject("stt") ?: JSONObject()
        val tts = j.optJSONObject("tts") ?: JSONObject()
        return HealthInfo(
            version = j.optString("version", "?"),
            provider = j.optString("provider", "?"),
            backend = j.optString("backend", ""),
            model = j.optString("model", "?"),
            llmReachable = llm.optBoolean("reachable", false),
            llmReady = llm.optBoolean("ready", false),
            llmDetail = llm.optString("detail", ""),
            maxSessions = conc.optInt("max", 4),
            internetOn = internet.optBoolean("enabled", false),
            sttConfigured = stt.optBoolean("configured", false),
            ttsConfigured = tts.optBoolean("configured", false),
            ttsEngine = tts.optString("engine", ""),
            authRequired = j.optBoolean("authRequired", false),
            searchProvider = internet.optString("search", ""),
        )
    }

    /** Fetches natural speech (MP3 bytes) from the server's /api/tts proxy. Returns null on any failure. */
    fun tts(base: String, token: String, profile: String, text: String, speed: Float): ByteArray? {
        val conn = open(URL("$base/api/tts"), "POST", authHeaders(token, profile), connectMs = 6000, readMs = 30000)
        try {
            conn.doOutput = true
            conn.setRequestProperty("content-type", JSON)
            val body = JSONObject().put("text", text).put("speed", speed.toDouble())
            conn.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            val code = conn.responseCode
            if (code !in 200..299) return null
            val bytes = conn.inputStream.use { it.readBytes() }
            return if (bytes.isNotEmpty()) bytes else null
        } catch (_: Exception) {
            return null
        } finally {
            conn.disconnect()
        }
    }

    private fun parseSources(arr: JSONArray?): List<ToolSource> {
        val out = ArrayList<ToolSource>()
        if (arr == null) return out
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            out.add(ToolSource(o.optString("title", "Source"), o.optString("url", "")))
        }
        return out
    }

    fun history(base: String, token: String, profile: String, limit: Int = 60): List<HistoryItem> {
        val j = requestJson(base, "/api/history?profile=${enc(profile)}&limit=$limit", "GET", authHeaders(token, profile))
        val arr = j.optJSONArray("messages") ?: JSONArray()
        val out = ArrayList<HistoryItem>()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            out.add(
                HistoryItem(
                    id = o.optLong("id", 0),
                    role = o.optString("role", "assistant"),
                    content = o.optString("content", ""),
                    mood = o.optString("mood", ""),
                    createdAt = o.optLong("createdAt", 0),
                    sources = parseSources(o.optJSONArray("sources")),
                )
            )
        }
        return out
    }

    fun memory(base: String, token: String, profile: String, query: String = ""): MemorySnapshot {
        val suffix = if (query.isBlank()) "" else "&q=${enc(query)}"
        val j = requestJson(base, "/api/memory?profile=${enc(profile)}$suffix", "GET", authHeaders(token, profile))
        val s = j.optJSONObject("stats") ?: JSONObject()
        val factsArr = j.optJSONArray("facts") ?: JSONArray()
        val facts = ArrayList<FactItem>()
        for (i in 0 until factsArr.length()) {
            val o = factsArr.optJSONObject(i) ?: continue
            facts.add(
                FactItem(
                    id = o.optLong("id", 0),
                    text = o.optString("text", ""),
                    kind = o.optString("kind", "note"),
                    importance = o.optDouble("importance", 0.5),
                    useCount = o.optInt("useCount", 0),
                )
            )
        }
        val sumArr = j.optJSONArray("summaries") ?: JSONArray()
        val summaries = ArrayList<SummaryItem>()
        for (i in 0 until sumArr.length()) {
            val o = sumArr.optJSONObject(i) ?: continue
            summaries.add(
                SummaryItem(
                    id = o.optLong("id", 0),
                    level = o.optInt("level", 1),
                    content = o.optString("content", ""),
                    firstMessageId = o.optLong("firstMessageId", 0),
                    lastMessageId = o.optLong("lastMessageId", 0),
                )
            )
        }
        return MemorySnapshot(
            stats = MemoryStats(
                messages = s.optInt("messages", 0),
                facts = s.optInt("facts", 0),
                summaries = s.optInt("summaries", 0),
                devices = s.optInt("devices", 0),
                contextTokens = s.optInt("contextTokens", 8192),
                budgetTokens = s.optInt("budgetTokens", 6500),
                unsummarized = s.optInt("unsummarizedMessages", 0),
            ),
            facts = facts,
            summaries = summaries,
        )
    }

    fun addMemory(base: String, token: String, profile: String, text: String) {
        val body = JSONObject().put("text", text).put("profile", profile).put("kind", "note").put("importance", 0.9)
        requestJson(base, "/api/memory", "POST", authHeaders(token, null), body)
    }

    fun deleteFact(base: String, token: String, profile: String, id: Long) {
        requestJson(base, "/api/memory/facts/$id?profile=${enc(profile)}", "DELETE", authHeaders(token, null))
    }

    fun deleteSummary(base: String, token: String, profile: String, id: Long) {
        requestJson(base, "/api/memory/summaries/$id?profile=${enc(profile)}", "DELETE", authHeaders(token, null))
    }

    /** Streams a chat turn over SSE. Blocking — call from an IO dispatcher. */
    fun streamChat(
        base: String,
        token: String,
        profile: String,
        deviceId: String,
        deviceName: String,
        message: String,
        cancelled: AtomicBoolean,
        onEvent: (ChatEvent) -> Unit,
    ) {
        val headers = authHeaders(token, profile)
        headers["content-type"] = JSON
        headers["x-niko-device"] = deviceId
        headers["x-niko-device-name"] = deviceName
        headers["x-niko-platform"] = "android"
        val conn = open(URL("$base/api/chat"), "POST", headers, connectMs = 8000, readMs = 180000)
        try {
            conn.doOutput = true
            val body = JSONObject()
                .put("message", message)
                .put("profile", profile)
                .put("deviceId", deviceId)
                .put("deviceName", deviceName)
                .put("platform", "android")
            conn.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            val code = conn.responseCode
            if (code !in 200..299) throw errorFrom(conn, null)
            BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8)).use { reader ->
                var eventName = ""
                while (true) {
                    if (cancelled.get()) break
                    val line = reader.readLine() ?: break
                    when {
                        line.startsWith("event:") -> eventName = line.removePrefix("event:").trim()
                        line.startsWith("data:") -> {
                            val payload = line.removePrefix("data:").trim()
                            val ev = parseEvent(eventName, payload)
                            if (ev != null) onEvent(ev)
                        }
                    }
                }
            }
        } finally {
            conn.disconnect()
        }
    }

    private fun parseEvent(name: String, payload: String): ChatEvent? {
        val o = try {
            JSONObject(payload)
        } catch (_: Exception) {
            return null
        }
        return when (name) {
            "meta" -> ChatEvent.Meta(o.optString("profile", "owner"))
            "queued" -> ChatEvent.Queued(o.optInt("position", 0), o.optInt("active", 0), o.optInt("max", 4))
            "start" -> ChatEvent.Start(o.optLong("waitedMs", 0))
            "token" -> ChatEvent.Token(o.optString("text", ""))
            "tool_start" -> ChatEvent.ToolStart(o.optString("id", ""), o.optString("name", ""), o.optString("display", ""))
            "tool_end" -> ChatEvent.ToolEnd(
                o.optString("id", ""),
                o.optString("name", ""),
                o.optBoolean("ok", true),
                o.optString("display", ""),
                parseSources(o.optJSONArray("sources")),
            )
            "done" -> ChatEvent.Done(
                reply = o.optString("reply", ""),
                mood = o.optString("mood", "calm"),
                latencyMs = o.optLong("latencyMs", 0),
                model = o.optString("model", ""),
                toolRounds = o.optInt("toolRounds", 0),
                sources = parseSources(o.optJSONArray("sources")),
                compacted = o.optInt("compacted", 0),
            )
            "error" -> ChatEvent.Failure(o.optString("message", "Something went wrong."), o.optString("code", "error"))
            else -> null
        }
    }
}
