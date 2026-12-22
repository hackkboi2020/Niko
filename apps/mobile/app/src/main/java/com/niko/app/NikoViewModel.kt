package com.niko.app

import android.app.Application
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.media.audiofx.Visualizer
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.ContextCompat
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import java.io.File
import java.util.Locale
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.resume

data class UiMessage(
    val id: String,
    val role: String,
    val content: String,
    val meta: String = "",
    val sources: List<ToolSource> = emptyList(),
    val streaming: Boolean = false,
    val error: Boolean = false,
    val mood: String = "",
)

data class ToolNote(val id: String, val display: String)

class NikoViewModel(app: Application) : AndroidViewModel(app) {
    private val prefs = app.getSharedPreferences("niko", Context.MODE_PRIVATE)
    private val main = Handler(Looper.getMainLooper())

    /* ---------- persisted settings ---------- */
    var serverUrl by mutableStateOf(prefs.getString("serverUrl", "http://127.0.0.1:8787") ?: "http://127.0.0.1:8787")
    var token by mutableStateOf(prefs.getString("token", "") ?: "")
    var profile by mutableStateOf(prefs.getString("profile", "owner") ?: "owner")
    var autoSpeak by mutableStateOf(prefs.getBoolean("autoSpeak", true))
    var captions by mutableStateOf(prefs.getBoolean("captions", true))
    var speechRate by mutableStateOf(prefs.getFloat("speechRate", 0.92f))
    var voicePitch by mutableStateOf(prefs.getFloat("voicePitch", 0.55f))
    var bgColor by mutableStateOf(prefs.getString("bgColor", "#000000") ?: "#000000")
    var ambientGlow by mutableStateOf(prefs.getFloat("ambientGlow", 0.25f))
    var vizStrength by mutableStateOf(prefs.getFloat("vizStrength", 0.35f))
    var vizColorMode by mutableStateOf(prefs.getString("vizColorMode", "auto") ?: "auto")
    var vizColor by mutableStateOf(prefs.getString("vizColor", "#7cf29c") ?: "#7cf29c")

    val deviceId: String = prefs.getString("deviceId", null) ?: ("android-" + UUID.randomUUID().toString()).also {
        prefs.edit().putString("deviceId", it).apply()
    }
    val deviceName: String = "${Build.MANUFACTURER} ${Build.MODEL}".trim().ifBlank { "Android" }

    /* ---------- connection ---------- */
    var health by mutableStateOf<HealthInfo?>(null)
    var serverOk by mutableStateOf(false)
    var serverError by mutableStateOf("")
    var needsToken by mutableStateOf(false)
    var settingsStatus by mutableStateOf("Not checked yet.")
    var settingsOk by mutableStateOf<Boolean?>(null)
    var discovering by mutableStateOf(false)

    /* ---------- presence ---------- */
    var activity by mutableStateOf("idle") // idle | listening | thinking | speaking
    var mood by mutableStateOf("calm")
    var panelOpen by mutableStateOf(false)
    var tab by mutableStateOf("chat")
    var caption by mutableStateOf("")
    var toast by mutableStateOf("")
    var queuedText by mutableStateOf("")
    var listening by mutableStateOf(false)
    var partialSpeech by mutableStateOf("")
    var voiceLevel by mutableFloatStateOf(0f)

    /* ---------- chat ---------- */
    val messages = mutableStateListOf<UiMessage>()
    var streaming by mutableStateOf(false)
    val toolNotes = mutableStateListOf<ToolNote>()
    private var streamCancel: AtomicBoolean? = null
    private var streamJob: Job? = null
    private var lastUserText = ""

    /* ---------- memory ---------- */
    var memory by mutableStateOf<MemorySnapshot?>(null)
    var memQuery by mutableStateOf("")
    var memBusy by mutableStateOf(false)

    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private val speechBuf = StringBuilder()
    private var speechInThink = false
    private var speechPending = 0
    private var speechSpokeAny = false
    private var ttsMutedForTurn = false
    private var recognizer: SpeechRecognizer? = null
    private var toastJob: Job? = null
    private var captionJob: Job? = null

    private data class SpeechSeg(val text: String, var bytes: ByteArray? = null)
    private val speechQueue = ArrayDeque<SpeechSeg>()
    private var speechGen = 0
    private var speechWorker: Job? = null
    private var prefetchJob: Job? = null
    private var prefetchTarget: SpeechSeg? = null
    private var activePlayer: MediaPlayer? = null
    private var activeViz: Visualizer? = null
    private var activeFinish: ((Boolean) -> Unit)? = null
    private var activeClipToken = 0
    private var fallbackPulseJob: Job? = null

    val ttsConfigured: Boolean get() = health?.ttsConfigured == true
    val ttsEngineLabel: String
        get() = when (health?.ttsEngine) {
            "edge" -> "Neural voices"
            "kokoro" -> "Kokoro"
            else -> health?.ttsEngine?.ifBlank { "natural voice" } ?: "natural voice"
        }

    val visualState: String
        get() = when {
            !serverOk || needsToken -> "offline"
            activity == "listening" -> "listening"
            activity == "thinking" -> "thinking"
            health?.llmReady != true -> "offline"
            activity == "speaking" -> "speaking"
            else -> "idle"
        }

    val statusText: String
        get() = when {
            !serverOk -> "server offline"
            needsToken -> "token needed"
            health?.llmReady != true -> "${health?.model ?: "LLM"} · LLM offline"
            else -> health?.model ?: "online"
        }

    val hintText: String
        get() = when (visualState) {
            "offline" -> when {
                serverUrl.isBlank() -> "No server URL — double-tap for settings"
                !serverOk -> "Server offline — double-tap for settings"
                needsToken -> "Access token needed — double-tap for settings"
                else -> "LLM offline — double-tap for settings"
            }
            "listening" -> "Listening… tap to stop"
            "thinking" -> queuedText.ifBlank { "Thinking…" }
            "speaking" -> "Speaking… tap to hush"
            else -> ""
        }

    init {
        initTts()
        viewModelScope.launch {
            while (isActive) {
                refreshHealth()
                delay(15_000)
            }
        }
    }

    /* ============================================================
       Settings
       ============================================================ */
    private fun normalizeUrl(value: String): String {
        var s = value.trim()
        if (s.isEmpty()) return ""
        if (!s.startsWith("http://", true) && !s.startsWith("https://", true)) s = "http://$s"
        return s.trimEnd('/')
    }

    fun updateServerUrl(value: String) {
        serverUrl = normalizeUrl(value)
        prefs.edit().putString("serverUrl", serverUrl).apply()
        settingsStatus = "Not checked yet."
        settingsOk = null
        viewModelScope.launch { refreshHealth() }
    }

    fun updateToken(value: String) {
        token = value.trim()
        prefs.edit().putString("token", token).apply()
        viewModelScope.launch {
            refreshHealth()
            if (serverOk) loadHistory()
        }
    }

    fun updateProfile(value: String) {
        val clean = value.trim().filter { it.isLetterOrDigit() || it == '_' || it == '-' }.take(40)
        profile = clean.ifEmpty { "owner" }
        prefs.edit().putString("profile", profile).apply()
        viewModelScope.launch {
            loadHistory()
            loadMemory(memQuery)
        }
    }

    fun updateAutoSpeak(value: Boolean) {
        autoSpeak = value
        prefs.edit().putBoolean("autoSpeak", value).apply()
        if (!value) stopSpeaking()
    }

    fun updateCaptions(value: Boolean) {
        captions = value
        prefs.edit().putBoolean("captions", value).apply()
    }

    fun updateSpeechRate(value: Float) {
        speechRate = value.coerceIn(0.6f, 1.6f)
        prefs.edit().putFloat("speechRate", speechRate).apply()
    }

    fun updateVoicePitch(value: Float) {
        voicePitch = value.coerceIn(0.4f, 1.3f)
        prefs.edit().putFloat("voicePitch", voicePitch).apply()
    }

    private fun normalizeHex(raw: String): String? {
        var s = raw.trim().lowercase()
        if (s.startsWith("#")) s = s.substring(1)
        if (s.length == 3) s = s.map { "$it$it" }.joinToString("")
        if (s.length != 6) return null
        if (s.any { it !in "0123456789abcdef" }) return null
        return "#$s"
    }

    fun updateBgColor(raw: String): Boolean {
        val clean = normalizeHex(raw) ?: return false
        bgColor = clean
        prefs.edit().putString("bgColor", clean).apply()
        return true
    }

    fun updateAmbientGlow(value: Float) {
        ambientGlow = value.coerceIn(0f, 1f)
        prefs.edit().putFloat("ambientGlow", ambientGlow).apply()
    }

    fun updateVizStrength(value: Float) {
        vizStrength = value.coerceIn(0f, 1f)
        prefs.edit().putFloat("vizStrength", vizStrength).apply()
    }

    fun updateVizColorMode(mode: String) {
        vizColorMode = if (mode == "custom") "custom" else "auto"
        prefs.edit().putString("vizColorMode", vizColorMode).apply()
    }

    fun updateVizColor(raw: String) {
        val clean = normalizeHex(raw) ?: return
        vizColor = clean
        vizColorMode = "custom"
        prefs.edit().putString("vizColor", clean).putString("vizColorMode", "custom").apply()
    }

    /* ============================================================
       Connection
       ============================================================ */
    suspend fun refreshHealth() {
        val base = serverUrl
        if (base.isBlank()) {
            serverOk = false
            health = null
            serverError = "No server URL set"
            return
        }
        val wasOnline = serverOk
        try {
            val h = withContext(Dispatchers.IO) { NikoApi.health(base) }
            val changed = base != serverUrl
            if (changed) return
            health = h
            serverOk = true
            needsToken = false
            serverError = ""
            if (!wasOnline) {
                loadHistory()
                if (tab == "memory") loadMemory(memQuery)
            }
        } catch (e: ApiException) {
            if (base != serverUrl) return
            serverOk = false
            needsToken = e.status == 401 || e.status == 403
            serverError = if (needsToken) "Access token required" else e.message
        } catch (e: Exception) {
            if (base != serverUrl) return
            serverOk = false
            needsToken = false
            serverError = friendlyNetError(e)
        }
    }

    private fun friendlyNetError(e: Exception): String {
        val raw = e.message ?: e.javaClass.simpleName
        return when {
            raw.contains("ECONNREFUSED", true) || raw.contains("refused", true) -> "Connection refused — is the NIKO server running?"
            raw.contains("Unable to resolve host", true) || raw.contains("UnknownHost", true) -> "Host not found — check the server URL or Wi-Fi"
            raw.contains("timed out", true) || raw.contains("timeout", true) -> "Timed out"
            else -> raw
        }
    }

    fun testConnection() {
        viewModelScope.launch {
            settingsStatus = "Checking ${serverUrl.ifBlank { "(no URL)" }} …"
            settingsOk = null
            refreshHealth()
            val h = health
            settingsOk = serverOk && !needsToken && h != null
            settingsStatus = when {
                serverUrl.isBlank() -> "Enter your NIKO server URL first, for example http://192.168.1.20:8787"
                !serverOk -> "Cannot reach $serverUrl${if (serverError.isNotBlank()) " — $serverError" else ""}."
                needsToken -> "Server reachable, but it needs an access token. Enter it below and press Test."
                h == null -> "No response from server."
                else -> buildString {
                    append("Connected to NIKO v${h.version}")
                    append(" · backend ${h.backend.substringBefore(':').ifBlank { h.provider }}")
                    append(" · model ${h.model}")
                    if (h.llmReady) append(" · LLM ready") else append(" · LLM offline${if (h.llmDetail.isNotBlank()) " — ${h.llmDetail}" else ""}")
                    append(" · ${h.maxSessions} simultaneous sessions")
                    append(" · internet ${if (h.internetOn) "on" else "off"}")
                }
            }
        }
    }

    fun discoverServers() {
        if (discovering) return
        discovering = true
        viewModelScope.launch {
            val found = withContext(Dispatchers.IO) { Discovery.discover() }
            discovering = false
            if (found.isEmpty()) {
                showToast("No NIKO server found on this Wi-Fi. Check that the server is running and on the same network.")
            } else {
                serverUrl = found[0].url
                prefs.edit().putString("serverUrl", serverUrl).apply()
                showToast("Found ${found[0].name} at ${found[0].url}")
                refreshHealth()
                testConnection()
            }
        }
    }

    /* ============================================================
       History & memory
       ============================================================ */
    private suspend fun loadHistory() {
        if (streaming) return
        val base = serverUrl
        if (base.isBlank() || !serverOk) return
        try {
            val rows = withContext(Dispatchers.IO) { NikoApi.history(base, token, profile) }
            if (base != serverUrl || streaming) return
            messages.clear()
            for (r in rows) {
                if (r.role != "user" && r.role != "assistant") continue
                messages.add(
                    UiMessage(
                        id = "h${r.id}",
                        role = r.role,
                        content = r.content,
                        sources = r.sources,
                        mood = r.mood,
                    )
                )
            }
        } catch (e: ApiException) {
            if (e.status == 401) needsToken = true
        } catch (_: Exception) {
        }
    }

    fun loadMemory(query: String = memQuery) {
        memQuery = query
        val base = serverUrl
        if (base.isBlank() || !serverOk) {
            memBusy = false
            return
        }
        memBusy = true
        viewModelScope.launch {
            try {
                val snap = withContext(Dispatchers.IO) { NikoApi.memory(base, token, profile, query) }
                if (base == serverUrl) memory = snap
            } catch (e: ApiException) {
                if (e.status == 401) needsToken = true
                showToast(e.message)
            } catch (e: Exception) {
                showToast("Could not load memory: ${friendlyNetError(e)}")
            } finally {
                memBusy = false
            }
        }
    }

    fun addMemory(text: String) {
        val clean = text.trim()
        if (clean.length < 2) return
        val base = serverUrl
        viewModelScope.launch {
            try {
                withContext(Dispatchers.IO) { NikoApi.addMemory(base, token, profile, clean) }
                showToast("NIKO will remember that.")
                loadMemory(memQuery)
            } catch (e: Exception) {
                showToast(e.message ?: "Could not save memory")
            }
        }
    }

    fun deleteFact(id: Long) {
        val base = serverUrl
        viewModelScope.launch {
            try {
                withContext(Dispatchers.IO) { NikoApi.deleteFact(base, token, profile, id) }
                showToast("Forgotten.")
                loadMemory(memQuery)
            } catch (e: Exception) {
                showToast(e.message ?: "Could not forget")
            }
        }
    }

    fun deleteSummary(id: Long) {
        val base = serverUrl
        viewModelScope.launch {
            try {
                withContext(Dispatchers.IO) { NikoApi.deleteSummary(base, token, profile, id) }
                showToast("Summary removed.")
                loadMemory(memQuery)
            } catch (e: Exception) {
                showToast(e.message ?: "Could not remove summary")
            }
        }
    }

    /* ============================================================
       Chat
       ============================================================ */
    fun sendMessage(raw: String) {
        val text = raw.trim()
        if (text.isEmpty() || streaming) return
        if (!serverOk || needsToken) {
            tab = "settings"
            panelOpen = true
            showToast(if (needsToken) "Enter the access token in Settings first." else "Server offline — check Settings.")
            return
        }
        stopSpeaking()
        ttsMutedForTurn = false
        lastUserText = text
        messages.add(UiMessage("u" + UUID.randomUUID(), "user", text))
        val aId = "a" + UUID.randomUUID()
        messages.add(UiMessage(aId, "assistant", "", streaming = true))
        streaming = true
        activity = "thinking"
        queuedText = ""
        toolNotes.clear()
        caption = ""
        val cancel = AtomicBoolean(false)
        streamCancel = cancel
        var turnMood = "calm"
        val sources = ArrayList<ToolSource>()
        val base = serverUrl
        streamJob = viewModelScope.launch {
            var failed: String? = null
            try {
                withContext(Dispatchers.IO) {
                    NikoApi.streamChat(base, token, profile, deviceId, deviceName, text, cancel) { ev ->
                        main.post {
                            when (ev) {
                                is ChatEvent.Meta -> {}
                                is ChatEvent.Queued -> queuedText = "Queued · #${ev.position}"
                                is ChatEvent.Start -> queuedText = ""
                                is ChatEvent.Token -> {
                                    updateMessage(aId) { it.copy(content = it.content + ev.text, streaming = true) }
                                    if (autoSpeak) feedSpeech(ev.text)
                                    val cur = messages.firstOrNull { it.id == aId }?.content ?: ""
                                    if (captions && !panelOpen) caption = cur.takeLast(220)
                                }
                                is ChatEvent.ToolStart -> {
                                    if (toolNotes.none { it.id == ev.id }) toolNotes.add(ToolNote(ev.id, ev.display))
                                }
                                is ChatEvent.ToolEnd -> {
                                    toolNotes.removeAll { it.id == ev.id }
                                    for (s in ev.sources) if (sources.none { it.url == s.url }) sources.add(s)
                                }
                                is ChatEvent.Done -> {
                                    turnMood = ev.mood.ifBlank { "calm" }
                                    mood = turnMood
                                    val steps = if (ev.toolRounds > 0) " · ${ev.toolRounds} web step${if (ev.toolRounds == 1) "" else "s"}" else ""
                                    val meta = "NIKO · ${formatSeconds(ev.latencyMs)}$steps"
                                    val allSources = if (ev.sources.isNotEmpty()) ev.sources else sources.toList()
                                    updateMessage(aId) {
                                        it.copy(
                                            content = ev.reply.ifBlank { it.content },
                                            streaming = false,
                                            meta = meta,
                                            sources = allSources,
                                            mood = turnMood,
                                        )
                                    }
                                    if (autoSpeak) {
                                        caption = ev.reply
                                        if (!ttsMutedForTurn) {
                                            val tail = speechBuf.toString().trim()
                                            speechBuf.setLength(0)
                                            speechInThink = false
                                            if (!speechSpokeAny) {
                                                speakInternal(ev.reply, flush = true)
                                            } else if (tail.isNotEmpty()) {
                                                speakInternal(tail, flush = false)
                                            }
                                        }
                                    } else if (captions) {
                                        caption = ev.reply.take(260)
                                        scheduleCaptionClear(7000)
                                    }
                                }
                                is ChatEvent.Failure -> {
                                    failed = ev.message
                                    mood = "error"
                                }
                            }
                        }
                    }
                }
            } catch (e: Exception) {
                failed = if (cancel.get()) null else friendlyNetError(e)
            } finally {
                withContext(Dispatchers.Main.immediate) {
                    val err = failed
                    if (err != null) {
                        updateMessage(aId) {
                            it.copy(
                                content = if (it.content.isBlank()) err else it.content + "\n\n($err)",
                                streaming = false,
                                error = it.content.isBlank(),
                                meta = if (it.content.isBlank()) "" else it.meta,
                            )
                        }
                        mood = "error"
                        showToast(err)
                        if (activity == "thinking") activity = "idle"
                        serverOk = serverOk && !err.contains("refused", true) && !err.contains("resolve", true)
                        viewModelScope.launch { refreshHealth() }
                    } else {
                        updateMessage(aId) { it.copy(streaming = false) }
                        if (activity == "thinking") activity = "idle"
                        if (cancel.get() && captions && !panelOpen) {
                            val partial = messages.firstOrNull { it.id == aId }?.content ?: ""
                            caption = partial.takeLast(220)
                            scheduleCaptionClear(3000)
                        }
                    }
                    toolNotes.clear()
                    queuedText = ""
                    streaming = false
                    streamCancel = null
                    streamJob = null
                }
            }
        }
    }

    private fun updateMessage(id: String, transform: (UiMessage) -> UiMessage) {
        val idx = messages.indexOfFirst { it.id == id }
        if (idx >= 0) messages[idx] = transform(messages[idx])
    }

    private fun formatSeconds(ms: Long): String {
        val s = ms / 1000.0
        return if (s < 10) String.format(Locale.US, "%.1fs", s) else "${Math.round(s)}s"
    }

    fun retryLast() {
        if (lastUserText.isNotBlank() && !streaming) {
            // drop the trailing failed assistant bubble before retrying
            if (messages.isNotEmpty() && messages.last().role == "assistant") messages.removeAt(messages.size - 1)
            sendMessage(lastUserText)
        }
    }

    fun stopStreaming() {
        streamCancel?.set(true)
        streamJob?.cancel()
        streamCancel = null
        streamJob = null
        streaming = false
        toolNotes.clear()
        queuedText = ""
        if (activity == "thinking") activity = "idle"
        val last = messages.lastOrNull()
        if (last != null && last.streaming) {
            updateMessage(last.id) {
                it.copy(streaming = false, content = it.content.ifBlank { "Stopped." })
            }
        }
    }

    /* ============================================================
       Panel + bubble tap
       ============================================================ */
    fun openPanel() {
        panelOpen = true
        caption = ""
        if (tab == "memory" && memory == null) loadMemory()
    }

    fun closePanel() {
        panelOpen = false
    }

    fun switchTab(next: String) {
        tab = next
        if (next == "memory") loadMemory(memQuery)
    }

    fun onBubbleTap() {
        when {
            visualState == "listening" -> stopListening()
            visualState == "offline" -> {
                tab = "settings"
                openPanel()
            }
            visualState == "thinking" || streaming -> stopStreaming()
            visualState == "speaking" -> stopSpeaking()
            else -> startListening()
        }
    }

    fun showToast(message: String) {
        toast = message
        toastJob?.cancel()
        toastJob = viewModelScope.launch {
            delay(3600)
            if (toast == message) toast = ""
        }
    }

    private fun scheduleCaptionClear(ms: Long) {
        captionJob?.cancel()
        captionJob = viewModelScope.launch {
            delay(ms)
            caption = ""
        }
    }

    /* ============================================================
       Voice input (Android SpeechRecognizer)
       ============================================================ */
    private fun ensureRecognizer(): SpeechRecognizer? {
        if (recognizer != null) return recognizer
        if (!SpeechRecognizer.isRecognitionAvailable(getApplication())) return null
        val r = SpeechRecognizer.createSpeechRecognizer(getApplication<Application>())
        r.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) {
                activity = "listening"
                listening = true
                partialSpeech = ""
            }

            override fun onBeginningOfSpeech() {}
            override fun onRmsChanged(rmsdB: Float) {}
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() {
                listening = false
            }

            override fun onError(error: Int) {
                listening = false
                if (activity == "listening") activity = "idle"
                partialSpeech = ""
                when (error) {
                    SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT ->
                        if (caption.isBlank()) showToast("Didn't catch that — tap and try again")
                    SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS ->
                        showToast("Microphone permission is needed for voice input")
                    SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT ->
                        showToast("Speech recognition needs a network or offline language pack")
                    SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> showToast("Speech recognizer is busy — try again")
                    else -> {}
                }
                if (!streaming && activity == "listening") activity = "idle"
                caption = ""
            }

            override fun onResults(results: Bundle?) {
                listening = false
                partialSpeech = ""
                if (activity == "listening") activity = "idle"
                val text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim().orEmpty()
                if (text.isNotEmpty()) {
                    sendMessage(text)
                } else {
                    caption = ""
                    showToast("Didn't catch that — tap and try again")
                }
            }

            override fun onPartialResults(partialResults: Bundle?) {
                val t = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
                if (t.isNotBlank()) {
                    partialSpeech = t
                    caption = t
                }
            }

            override fun onEvent(eventType: Int, params: Bundle?) {}
        })
        recognizer = r
        return r
    }

    fun startListening() {
        if (streaming) return
        if (activity == "listening") {
            stopListening()
            return
        }
        val app = getApplication<Application>()
        if (ContextCompat.checkSelfPermission(app, android.Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            showToast("Microphone permission is needed for voice input")
            return
        }
        stopSpeaking()
        val r = ensureRecognizer()
        if (r == null) {
            showToast("Speech recognition isn't available on this device — type in Chat instead")
            openPanel()
            tab = "chat"
            return
        }
        caption = ""
        partialSpeech = ""
        activity = "listening"
        listening = true
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, Locale.getDefault().toLanguageTag())
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, app.packageName)
        }
        try {
            r.startListening(intent)
        } catch (e: Exception) {
            listening = false
            activity = "idle"
            showToast("Could not start speech recognition")
        }
    }

    fun stopListening() {
        if (!listening && activity != "listening") return
        try {
            recognizer?.stopListening()
        } catch (_: Exception) {
        }
        // If no result arrives shortly, fall back to idle.
        viewModelScope.launch {
            delay(2500)
            if (activity == "listening" && !streaming) {
                listening = false
                activity = "idle"
                caption = ""
            }
        }
    }

    /* ============================================================
       Voice output (Android TextToSpeech)
       ============================================================ */
    private fun initTts() {
        try {
            tts = TextToSpeech(getApplication<Application>()) { status ->
                if (status == TextToSpeech.SUCCESS) {
                    ttsReady = true
                    tts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                        override fun onStart(utteranceId: String?) {}
                        override fun onDone(utteranceId: String?) {
                            main.post { onSpeechFinished() }
                        }

                        @Deprecated("Deprecated in Java")
                        override fun onError(utteranceId: String?) {
                            main.post { onSpeechFinished() }
                        }

                        override fun onError(utteranceId: String?, errorCode: Int) {
                            main.post { onSpeechFinished() }
                        }
                    })
                }
            }
        } catch (_: Exception) {
            tts = null
        }
    }

    private fun onSpeechFinished() {
        if (speechPending > 0) speechPending--
        if (speechPending > 0) return
        if (activePlayer != null) return
        if (activity == "speaking") activity = "idle"
        if (captionJob == null || !captionJob!!.isActive) scheduleCaptionClear(1600)
    }

    private fun looksTurkish(text: String): Boolean {
        if (text.any { it in "ğşıİçöüĞŞÖÜÇ" }) return true
        return Regex("\\b(ve|bir|için|sen|ben|merhaba|evet|hayır|çok|nasıl|neden|şey|değil)\\b", RegexOption.IGNORE_CASE)
            .containsMatchIn(text)
    }

    private fun stripForSpeech(text: String): String {
        return text
            .replace(Regex("```[\\s\\S]*?```"), " code block. ")
            .replace(Regex("\\[([^\\]]+)\\]\\((https?://[^\\s)]+)\\)"), "$1")
            .replace(Regex("https?://\\S+"), " link ")
            .replace(Regex("[\\uD83C-\\uDBFF][\\uDC00-\\uDFFF]"), " ")
            .replace(Regex("[\\u2600-\\u27BF\\u2B00-\\u2BFF\\uFE0F\\u200D\\u20E3]"), " ")
            .replace(Regex("[*_`#>|~^]"), " ")
            .replace(Regex("\\s+"), " ")
            .trim()
            .take(1400)
    }

    private val maleVoiceHint = Regex("\\b(male|man|david|mark|fred|aaron|guy|george|ryan|christopher|eric|roger|steffan|andrew|brian|alex|daniel|james|thomas|oliver|arthur|liam|william|noah|ethan|tolga|ahmet|mehmet|emre|kerem|burak)\\b", RegexOption.IGNORE_CASE)
    private val femaleVoiceHint = Regex("\\b(female|woman|zira|hazel|susan|samantha|karen|victoria|emel|filiz|aria|jenny|michelle|monica|paulina|amelie|joanna|salli|kimberly|ivy|kendra|moira|tessa|fiona|serena|allison|ava|sara|zoe|libby|sonia|natasha|clara|elsa|martha)\\b", RegexOption.IGNORE_CASE)
    private val qualityVoiceHint = Regex("natural|neural|premium|enhanced", RegexOption.IGNORE_CASE)

    private fun pickDeepVoice(engine: TextToSpeech, wanted: Locale): Voice? {
        val all = try {
            engine.voices
        } catch (_: Exception) {
            null
        } ?: return null
        val lang = wanted.language.lowercase()
        val matching = all.filter { v -> v.locale.language.lowercase() == lang }
        if (matching.isEmpty()) return null
        var best: Voice? = matching.firstOrNull()
        var bestScore = Int.MIN_VALUE
        for (v in matching) {
            val name = v.name ?: ""
            var score = 0
            if (qualityVoiceHint.containsMatchIn(name)) score += 3
            if (maleVoiceHint.containsMatchIn(name)) score += 10
            if (femaleVoiceHint.containsMatchIn(name)) score -= 14
            if (v.locale.country.isNotEmpty() && v.locale.country == wanted.country) score += 1
            if (score > bestScore) {
                bestScore = score
                best = v
            }
        }
        return best
    }

    private val sentenceEndRegex = Regex("[.!?…]+[\"')]*\\s+")

    private fun feedSpeech(delta: String) {
        if (!autoSpeak || ttsMutedForTurn) return
        if (speechInThink) {
            val end = delta.indexOf("</think>")
            if (end < 0) return
            speechInThink = false
            speechBuf.append(delta.substring(end + 8))
        } else {
            val start = delta.indexOf("<think>")
            if (start < 0) {
                speechBuf.append(delta)
            } else {
                speechBuf.append(delta.substring(0, start))
                val rest = delta.substring(start + 7)
                val end = rest.indexOf("</think>")
                if (end < 0) speechInThink = true else speechBuf.append(rest.substring(end + 8))
            }
        }
        while (true) {
            val buf = speechBuf.toString()
            val m = sentenceEndRegex.find(buf) ?: break
            val cut = m.range.last + 1
            val sentence = buf.substring(0, cut).trim()
            speechBuf.delete(0, cut)
            if (sentence.isNotEmpty()) speakInternal(sentence, flush = !speechSpokeAny)
        }
        if (speechBuf.length > 220) {
            val buf = speechBuf.toString()
            var cut = buf.lastIndexOf(' ', 180)
            if (cut < 40) cut = 180
            val sentence = buf.substring(0, cut).trim()
            speechBuf.delete(0, cut)
            if (sentence.isNotEmpty()) speakInternal(sentence, flush = !speechSpokeAny)
        }
    }

    private fun speakInternal(text: String, flush: Boolean = true) {
        val clean = stripForSpeech(text)
        if (clean.isBlank()) {
            if (flush && speechPending == 0 && activity == "speaking" && activePlayer == null) activity = "idle"
            return
        }
        if (ttsConfigured) {
            enqueueServerSpeech(clean, flush)
            return
        }
        speakSystem(clean, flush)
    }

    private fun speakSystem(clean: String, flush: Boolean) {
        val engine = tts
        if (engine == null || !ttsReady) {
            if (activity == "speaking" && speechPending == 0 && activePlayer == null) activity = "idle"
            if (captions) scheduleCaptionClear(7000)
            return
        }
        try {
            val wanted = if (looksTurkish(clean)) Locale("tr", "TR") else Locale.getDefault()
            val langResult = engine.setLanguage(wanted)
            if (langResult == TextToSpeech.LANG_MISSING_DATA || langResult == TextToSpeech.LANG_NOT_SUPPORTED) {
                engine.setLanguage(if (looksTurkish(clean)) Locale.US else wanted)
            }
            engine.setSpeechRate(speechRate)
            engine.setPitch(voicePitch)
            try {
                engine.setVoice(pickDeepVoice(engine, wanted))
            } catch (_: Exception) {
            }
            val mode = if (flush) TextToSpeech.QUEUE_FLUSH else TextToSpeech.QUEUE_ADD
            val res = engine.speak(clean, mode, null, "niko-" + System.nanoTime())
            if (res == TextToSpeech.SUCCESS) {
                if (flush) speechPending = 0
                speechPending++
                speechSpokeAny = true
                activity = "speaking"
            } else if (flush) {
                if (speechPending == 0 && activePlayer == null) activity = "idle"
                if (captions) scheduleCaptionClear(7000)
            }
        } catch (_: Exception) {
            if (flush && speechPending == 0 && activePlayer == null) activity = "idle"
        }
    }

    /* ---------- natural server voice (edge-tts / Kokoro, sentence by sentence) ---------- */
    private fun enqueueServerSpeech(clean: String, flush: Boolean) {
        if (flush) {
            speechGen++
            speechQueue.clear()
            prefetchJob?.cancel()
            prefetchJob = null
            prefetchTarget = null
            stopAudioNow()
            speechQueue.addLast(SpeechSeg(clean))
            speechSpokeAny = true
            startWorker(speechGen)
        } else {
            speechQueue.addLast(SpeechSeg(clean))
            startPrefetch()
            if (speechWorker?.isActive != true) startWorker(speechGen)
        }
    }

    private fun startWorker(gen: Int) {
        speechWorker?.cancel()
        speechWorker = viewModelScope.launch { runSpeechWorker(gen) }
    }

    private fun startPrefetch() {
        if (prefetchJob?.isActive == true) return
        val target = speechQueue.firstOrNull { it.bytes == null } ?: return
        prefetchTarget = target
        val gen = speechGen
        prefetchJob = viewModelScope.launch {
            val bytes = fetchTtsBytes(target.text)
            if (gen == speechGen && bytes != null) target.bytes = bytes
        }
    }

    private suspend fun fetchTtsBytes(text: String): ByteArray? {
        val base = serverUrl
        val tok = token
        val prof = profile
        val speed = speechRate
        return withContext(Dispatchers.IO) { NikoApi.tts(base, tok, prof, text, speed) }
    }

    private suspend fun runSpeechWorker(gen: Int) {
        while (speechGen == gen) {
            val seg = speechQueue.firstOrNull() ?: break
            var bytes = seg.bytes
            if (bytes == null) {
                val pj = prefetchJob
                if (prefetchTarget === seg && pj != null) {
                    pj.join()
                    bytes = seg.bytes
                }
                if (bytes == null) {
                    bytes = fetchTtsBytes(seg.text)
                    seg.bytes = bytes
                }
            }
            if (speechGen != gen) break
            speechQueue.removeFirst()
            if (bytes == null || bytes.isEmpty()) {
                // Server voice unavailable for this sentence: fall back to the phone voice.
                speakSystem(seg.text, flush = false)
                continue
            }
            startPrefetch()
            val ok = playClip(bytes, gen)
            if (speechGen != gen) break
            if (!ok) {
                speakSystem(seg.text, flush = false)
            } else {
                activity = "speaking"
            }
        }
        if (speechGen == gen) {
            speechWorker = null
            prefetchJob?.cancel()
            prefetchJob = null
            prefetchTarget = null
            voiceLevel = 0f
            if (activity == "speaking" && speechPending == 0 && activePlayer == null) activity = "idle"
            if (captions) scheduleCaptionClear(1600)
        }
    }

    private suspend fun playClip(bytes: ByteArray, gen: Int): Boolean {
        val app = getApplication<Application>()
        val file = File(app.cacheDir, "niko-tts-${System.nanoTime()}.mp3")
        try {
            file.writeBytes(bytes)
        } catch (_: Exception) {
            return false
        }
        return suspendCancellableCoroutine { cont ->
            val myToken = activeClipToken + 1
            activeClipToken = myToken
            var finished = false
            fun finish(ok: Boolean) {
                if (finished) return
                finished = true
                if (activeClipToken == myToken) {
                    activeFinish = null
                    releaseAudio()
                }
                try {
                    file.delete()
                } catch (_: Exception) {
                }
                if (cont.isActive) cont.resume(ok)
            }
            cont.invokeOnCancellation {
                if (!finished) {
                    finished = true
                    main.post {
                        if (activeClipToken == myToken) {
                            activeFinish = null
                            releaseAudio()
                        }
                        try {
                            file.delete()
                        } catch (_: Exception) {
                        }
                    }
                }
            }
            var mp: MediaPlayer? = null
            try {
                mp = MediaPlayer()
                mp.setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build()
                )
                mp.setDataSource(file.absolutePath)
                mp.setOnCompletionListener { finish(true) }
                mp.setOnErrorListener { _, _, _ ->
                    finish(false)
                    true
                }
                mp.prepare()
                if (gen != speechGen) {
                    mp.release()
                    file.delete()
                    if (cont.isActive) cont.resume(false)
                    return@suspendCancellableCoroutine
                }
                activePlayer = mp
                activeFinish = { ok -> finish(ok) }
                startVisualizer(mp, gen)
                activity = "speaking"
                mp.start()
            } catch (_: Exception) {
                try {
                    mp?.release()
                } catch (_: Exception) {
                }
                if (activeClipToken == myToken) {
                    activeFinish = null
                    releaseAudio()
                }
                try {
                    file.delete()
                } catch (_: Exception) {
                }
                if (cont.isActive) cont.resume(false)
            }
        }
    }

    private fun startVisualizer(mp: MediaPlayer, gen: Int) {
        try {
            val viz = Visualizer(mp.audioSessionId)
            val size = Visualizer.getCaptureSizeRange()[0]
            viz.captureSize = size
            viz.setDataCaptureListener(object : Visualizer.OnDataCaptureListener {
                override fun onWaveFormDataCapture(visualizer: Visualizer?, waveform: ByteArray?, samplingRate: Int) {
                    if (waveform == null || waveform.isEmpty()) return
                    var sum = 0.0
                    for (b in waveform) {
                        val x = ((b.toInt() and 0xFF) - 128) / 128.0
                        sum += x * x
                    }
                    val rms = kotlin.math.sqrt(sum / waveform.size)
                    val lvl = Math.min(1.0, Math.pow(rms * 3.2, 0.7) * 1.45).toFloat()
                    main.post {
                        if (gen == speechGen && activity == "speaking") voiceLevel = lvl
                    }
                }

                override fun onFftDataCapture(visualizer: Visualizer?, fft: ByteArray?, samplingRate: Int) {}
            }, Visualizer.getMaxCaptureRate() / 2, true, false)
            viz.enabled = true
            activeViz = viz
            stopFallbackPulse()
        } catch (_: Exception) {
            // Visualizer unavailable or blocked: keep the bubble alive with a gentle synthetic pulse.
            startFallbackPulse(gen)
        }
    }

    private fun startFallbackPulse(gen: Int) {
        stopFallbackPulse()
        fallbackPulseJob = viewModelScope.launch {
            var step = 0
            while (isActive && gen == speechGen) {
                step++
                val lvl = 0.3 + 0.32 * Math.abs(kotlin.math.sin(step * 1.37)) + Math.random() * 0.12
                voiceLevel = lvl.coerceAtMost(1.0).toFloat()
                delay(110)
            }
        }
    }

    private fun stopFallbackPulse() {
        fallbackPulseJob?.cancel()
        fallbackPulseJob = null
    }

    private fun releaseAudio() {
        stopFallbackPulse()
        try {
            activeViz?.enabled = false
            activeViz?.release()
        } catch (_: Exception) {
        }
        activeViz = null
        try {
            activePlayer?.setOnCompletionListener(null)
            activePlayer?.setOnErrorListener(null)
            activePlayer?.release()
        } catch (_: Exception) {
        }
        activePlayer = null
        voiceLevel = 0f
    }

    private fun stopAudioNow() {
        activeClipToken++
        val fin = activeFinish
        activeFinish = null
        if (fin != null) {
            try {
                fin(false)
            } catch (_: Exception) {
            }
        }
        releaseAudio()
    }

    fun stopSpeaking() {
        ttsMutedForTurn = true
        speechBuf.setLength(0)
        speechInThink = false
        speechPending = 0
        speechSpokeAny = false
        speechGen++
        speechQueue.clear()
        prefetchJob?.cancel()
        prefetchJob = null
        prefetchTarget = null
        stopAudioNow()
        speechWorker?.cancel()
        speechWorker = null
        try {
            tts?.stop()
        } catch (_: Exception) {
        }
        if (activity == "speaking") activity = "idle"
        voiceLevel = 0f
        captionJob?.cancel()
        caption = ""
    }

    fun replaySpeech() {
        val last = messages.lastOrNull { it.role == "assistant" && !it.error && it.content.isNotBlank() } ?: return
        stopSpeaking()
        ttsMutedForTurn = false
        caption = last.content
        speakInternal(last.content, flush = true)
    }

    override fun onCleared() {
        super.onCleared()
        speechGen++
        speechQueue.clear()
        prefetchJob?.cancel()
        speechWorker?.cancel()
        stopAudioNow()
        try {
            tts?.stop()
            tts?.shutdown()
        } catch (_: Exception) {
        }
        try {
            recognizer?.destroy()
        } catch (_: Exception) {
        }
        streamCancel?.set(true)
        streamJob?.cancel()
    }
}
