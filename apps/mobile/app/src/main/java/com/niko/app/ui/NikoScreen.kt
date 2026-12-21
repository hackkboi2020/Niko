package com.niko.app.ui

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import com.niko.app.FactItem
import com.niko.app.NikoViewModel
import com.niko.app.SummaryItem
import com.niko.app.ToolNote
import com.niko.app.ToolSource
import com.niko.app.UiMessage
import kotlin.math.roundToInt

@Composable
fun NikoApp(vm: NikoViewModel) {
    val context = LocalContext.current
    val micLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) vm.startListening() else vm.showToast("Microphone permission is needed for voice input")
    }
    val askMicAndListen: () -> Unit = {
        val granted = ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        if (granted) vm.startListening() else micLauncher.launch(Manifest.permission.RECORD_AUDIO)
    }
    val handleTap: () -> Unit = {
        when (vm.visualState) {
            "idle" -> if (vm.streaming) vm.stopStreaming() else askMicAndListen()
            else -> vm.onBubbleTap()
        }
    }
    val handleDoubleTap: () -> Unit = { vm.openPanel() }

    val time = remember { mutableFloatStateOf(0f) }
    LaunchedEffect(Unit) {
        val start = withFrameNanos { it }
        while (true) {
            withFrameNanos { now -> time.floatValue = (now - start) / 1_000_000_000f }
        }
    }
    BackHandler(enabled = vm.panelOpen) { vm.closePanel() }

    val bg = remember(vm.bgColor) { hexColor(vm.bgColor, Color.Black) }
    BoxWithConstraints(
        modifier = Modifier
            .fillMaxSize()
            .background(bg)
            .windowInsetsPadding(WindowInsets.systemBars)
    ) {
        val density = LocalDensity.current
        val imeOpen = WindowInsets.ime.getBottom(density) > 0
        val panelHeight: Dp = maxHeight * (if (imeOpen) 0.60f else 0.65f)
        val pulseKey = vm.messages.lastOrNull()?.content?.length ?: 0

        if (vm.visualState != "offline" && vm.ambientGlow > 0.01f) {
            val aura = paletteFor(vm.visualState, vm.mood, vm.vizColorMode, vm.vizColor)
            val glowAlpha = (vm.ambientGlow * 0.5f).coerceIn(0f, 0.5f)
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(
                        Brush.radialGradient(
                            colors = listOf(
                                aura.halo.copy(alpha = glowAlpha),
                                aura.halo.copy(alpha = glowAlpha * 0.35f),
                                Color.Transparent,
                            )
                        )
                    )
            )
        }

        TopBar(vm)

        if (!vm.panelOpen) {
            NikoBubble(
                state = vm.visualState,
                mood = vm.mood,
                compact = false,
                time = time.floatValue,
                pulseKey = pulseKey,
                modifier = Modifier.fillMaxSize().padding(top = 46.dp),
                intensity = vm.vizStrength,
                vizMode = vm.vizColorMode,
                vizColor = vm.vizColor,
                onTap = handleTap,
                onDoubleTap = handleDoubleTap,
            )
            Column(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .padding(horizontal = 28.dp)
                    .padding(bottom = 24.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                if (vm.captions && vm.caption.isNotBlank() && vm.visualState != "offline") {
                    Text(
                        text = vm.caption,
                        color = TextMain.copy(alpha = 0.93f),
                        fontSize = 15.sp,
                        lineHeight = 22.sp,
                        textAlign = TextAlign.Center,
                        maxLines = 4,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Spacer(Modifier.height(14.dp))
                }
                if (vm.visualState == "idle") IdleHint() else Text(vm.hintText, color = TextDim, fontSize = 14.sp, textAlign = TextAlign.Center)
            }
        } else {
            NikoBubble(
                state = vm.visualState,
                mood = vm.mood,
                compact = true,
                time = time.floatValue,
                pulseKey = pulseKey,
                modifier = Modifier.fillMaxWidth().height(192.dp).padding(top = 46.dp),
                intensity = vm.vizStrength,
                vizMode = vm.vizColorMode,
                vizColor = vm.vizColor,
                onTap = handleTap,
                onDoubleTap = handleDoubleTap,
            )
            Box(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .imePadding()
            ) {
                AnimatedVisibility(
                    visible = vm.panelOpen,
                    enter = slideInVertically(initialOffsetY = { it / 3 }, animationSpec = tween(260)) + fadeIn(tween(200)),
                    exit = slideOutVertically(targetOffsetY = { it / 3 }, animationSpec = tween(180)) + fadeOut(tween(140)),
                ) {
                    Panel(vm, Modifier.fillMaxWidth().height(panelHeight))
                }
            }
        }

        if (vm.toast.isNotBlank()) {
            Box(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .padding(horizontal = 24.dp)
                    .padding(bottom = if (vm.panelOpen) 18.dp else 78.dp)
                    .imePadding(),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = vm.toast,
                    color = TextMain,
                    fontSize = 13.sp,
                    lineHeight = 18.sp,
                    textAlign = TextAlign.Center,
                    modifier = Modifier
                        .clip(RoundedCornerShape(16.dp))
                        .background(Color(0xF2141416))
                        .border(1.dp, LineSoft, RoundedCornerShape(16.dp))
                        .padding(horizontal = 16.dp, vertical = 10.dp),
                )
            }
        }
    }
}

@Composable
private fun TopBar(vm: NikoViewModel) {
    val dotColor = when (vm.visualState) {
        "offline" -> Color(0xFF707885)
        "listening" -> Color(0xFF5FE6F0)
        "thinking" -> Teal
        else -> Accent
    }
    Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(9.dp).clip(CircleShape).background(dotColor))
        Spacer(Modifier.width(10.dp))
        Text("NIKO", color = TextMain, fontSize = 15.sp, fontWeight = FontWeight.Bold, letterSpacing = 3.sp)
        Spacer(Modifier.width(12.dp))
        Text(vm.statusText, color = TextDim, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun IdleHint() {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text("tap", color = TextMain.copy(alpha = 0.92f), fontSize = 14.sp, fontWeight = FontWeight.Bold)
        Text(" to talk", color = TextDim, fontSize = 14.sp)
        Spacer(Modifier.width(14.dp))
        Box(Modifier.size(3.dp).clip(CircleShape).background(TextFaint))
        Spacer(Modifier.width(14.dp))
        Text("double-tap", color = TextMain.copy(alpha = 0.92f), fontSize = 14.sp, fontWeight = FontWeight.Bold)
        Text(" for panel", color = TextDim, fontSize = 14.sp)
    }
}

/* ============================================================
   Panel shell
   ============================================================ */
@Composable
private fun Panel(vm: NikoViewModel, modifier: Modifier = Modifier) {
    Column(
        modifier = modifier
            .clip(RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp))
            .background(PanelBg)
            .border(1.dp, LineSoft, RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp))
    ) {
        Box(Modifier.fillMaxWidth().padding(top = 9.dp, bottom = 2.dp), contentAlignment = Alignment.Center) {
            Box(Modifier.width(38.dp).height(4.dp).clip(RoundedCornerShape(50)).background(Color(0x33FFFFFF)))
        }
        Row(
            modifier = Modifier.fillMaxWidth().padding(start = 14.dp, end = 8.dp, bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(Modifier.clip(RoundedCornerShape(50)).background(Color(0xFF161618)).padding(4.dp)) {
                val tabs = listOf("chat" to "Chat", "memory" to "Memory", "settings" to "Settings")
                for ((key, label) in tabs) {
                    val active = vm.tab == key
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(50))
                            .background(if (active) Accent else Color.Transparent)
                            .clickable { vm.switchTab(key) }
                            .padding(horizontal = 15.dp, vertical = 8.dp)
                    ) {
                        Text(
                            label,
                            color = if (active) OnAccent else TextDim,
                            fontSize = 13.sp,
                            fontWeight = if (active) FontWeight.Bold else FontWeight.Medium,
                        )
                    }
                }
            }
            Spacer(Modifier.weight(1f))
            Box(
                modifier = Modifier.size(36.dp).clip(CircleShape).clickable { vm.closePanel() },
                contentAlignment = Alignment.Center,
            ) {
                Text("✕", color = TextDim, fontSize = 15.sp)
            }
        }
        Box(Modifier.fillMaxWidth().weight(1f)) {
            when (vm.tab) {
                "memory" -> MemoryTab(vm)
                "settings" -> SettingsTab(vm)
                else -> ChatTab(vm)
            }
        }
    }
}

/* ============================================================
   Chat
   ============================================================ */
@Composable
private fun ChatTab(vm: NikoViewModel) {
    var input by remember { mutableStateOf("") }
    val listState = rememberLazyListState()
    val itemCount = vm.messages.size + (if (vm.toolNotes.isNotEmpty()) 1 else 0)
    val lastLen = vm.messages.lastOrNull()?.content?.length ?: 0
    LaunchedEffect(itemCount, lastLen, vm.toolNotes.size) {
        if (itemCount > 0) {
            runCatching { listState.scrollToItem(itemCount - 1) }
        }
    }

    Column(Modifier.fillMaxSize().padding(horizontal = 14.dp)) {
        if (vm.messages.isEmpty()) {
            Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text("Hey — I'm NIKO.", color = TextMain, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
                    Spacer(Modifier.height(6.dp))
                    Text(
                        "Tap the bubble and talk, or type below.\nI remember what matters and can search the web.",
                        color = TextDim,
                        fontSize = 13.sp,
                        lineHeight = 19.sp,
                        textAlign = TextAlign.Center,
                    )
                }
            }
        } else {
            LazyColumn(
                state = listState,
                modifier = Modifier.weight(1f).fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(10.dp),
                contentPadding = PaddingValues(top = 8.dp, bottom = 10.dp),
            ) {
                itemsIndexed(vm.messages, key = { _, m -> m.id }) { index, m ->
                    MessageRow(vm, m, isLast = index == vm.messages.lastIndex)
                }
                if (vm.toolNotes.isNotEmpty()) {
                    item(key = "toolnotes") { ToolStrip(vm.toolNotes.toList()) }
                }
            }
        }

        ChipsRow { chip ->
            if (chip.endsWith("…")) {
                input = chip.removeSuffix("…") + " "
            } else {
                vm.sendMessage(chip)
            }
        }
        Spacer(Modifier.height(8.dp))
        Row(
            modifier = Modifier.fillMaxWidth().padding(bottom = 10.dp),
            verticalAlignment = Alignment.Bottom,
        ) {
            Box(
                modifier = Modifier
                    .weight(1f)
                    .clip(RoundedCornerShape(20.dp))
                    .background(FieldBg)
                    .border(1.dp, LineSoft, RoundedCornerShape(20.dp))
                    .padding(horizontal = 14.dp, vertical = 10.dp)
            ) {
                BasicTextField(
                    value = input,
                    onValueChange = { if (it.length <= 4000) input = it },
                    textStyle = TextStyle(color = TextMain, fontSize = 15.sp, lineHeight = 20.sp),
                    cursorBrush = SolidColor(Accent),
                    maxLines = 4,
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                    keyboardActions = KeyboardActions(onSend = {
                        if (input.isNotBlank() && !vm.streaming) {
                            val t = input
                            input = ""
                            vm.sendMessage(t)
                        }
                    }),
                    modifier = Modifier.fillMaxWidth(),
                    decorationBox = { inner ->
                        Box {
                            if (input.isEmpty()) Text("Message NIKO…", color = TextFaint, fontSize = 15.sp)
                            inner()
                        }
                    },
                )
            }
            Spacer(Modifier.width(8.dp))
            if (vm.streaming) {
                PillButton("Stop") { vm.stopStreaming() }
            } else {
                PillButton("Send", accent = true, enabled = input.isNotBlank()) {
                    val t = input.trim()
                    if (t.isNotEmpty()) {
                        input = ""
                        vm.sendMessage(t)
                    }
                }
            }
        }
    }
}

@Composable
private fun ChipsRow(onPick: (String) -> Unit) {
    val chips = listOf("Who are you?", "What do you remember about me?", "Search the web for…", "Remember that…")
    LazyRow(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        items(chips) { chip ->
            Text(
                text = chip,
                color = TextMain.copy(alpha = 0.92f),
                fontSize = 12.sp,
                maxLines = 1,
                modifier = Modifier
                    .clip(RoundedCornerShape(50))
                    .background(Color(0xFF151517))
                    .border(1.dp, LineSoft, RoundedCornerShape(50))
                    .clickable { onPick(chip) }
                    .padding(horizontal = 12.dp, vertical = 8.dp),
            )
        }
    }
}

@Composable
private fun MessageRow(vm: NikoViewModel, m: UiMessage, isLast: Boolean) {
    val uri = LocalUriHandler.current
    val isUser = m.role == "user"
    val bubbleShape = RoundedCornerShape(
        topStart = 18.dp,
        topEnd = 18.dp,
        bottomStart = if (isUser) 18.dp else 6.dp,
        bottomEnd = if (isUser) 6.dp else 18.dp,
    )
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = if (isUser) Arrangement.End else Arrangement.Start,
    ) {
        Column(
            modifier = Modifier.fillMaxWidth(if (isUser) 0.86f else 0.92f),
            horizontalAlignment = if (isUser) Alignment.End else Alignment.Start,
        ) {
            Box(
                modifier = Modifier
                    .clip(bubbleShape)
                    .background(
                        if (isUser) Brush.linearGradient(listOf(Color(0xFF2C3D36), Color(0xFF1F2D28)))
                        else Brush.linearGradient(listOf(Color(0xFF1B1B1E), Color(0xFF141416)))
                    )
                    .border(1.dp, if (isUser) Color(0x33A6EAC8) else LineSoft, bubbleShape)
                    .padding(horizontal = 14.dp, vertical = 10.dp)
            ) {
                if (m.streaming && m.content.isEmpty()) {
                    TypingDots()
                } else {
                    val shown = if (isUser) m.content else plainText(if (m.streaming) m.content + " ▍" else m.content)
                    Text(
                        text = shown,
                        color = if (m.error) Color(0xFFFFA3A3) else TextMain,
                        fontSize = 14.5.sp,
                        lineHeight = 21.sp,
                    )
                }
            }
            if (!isUser && m.sources.isNotEmpty()) {
                Spacer(Modifier.height(6.dp))
                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    for (s in m.sources.take(4)) {
                        Row(
                            modifier = Modifier
                                .clip(RoundedCornerShape(10.dp))
                                .clickable {
                                    if (s.url.startsWith("http://") || s.url.startsWith("https://")) {
                                        runCatching { uri.openUri(s.url) }
                                    }
                                }
                                .padding(horizontal = 4.dp, vertical = 3.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text("↗ ", color = Accent, fontSize = 12.sp)
                            Text(
                                text = s.title.ifBlank { s.url },
                                color = Accent,
                                fontSize = 12.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }
            }
            if (!isUser && (m.meta.isNotBlank() || (isLast && !m.streaming && (m.error || m.content.isNotBlank())))) {
                Spacer(Modifier.height(4.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (m.meta.isNotBlank()) Text(m.meta, color = TextFaint, fontSize = 11.sp)
                    if (isLast && !m.streaming && !m.error && m.content.isNotBlank()) {
                        if (m.meta.isNotBlank()) Text(" · ", color = TextFaint, fontSize = 11.sp)
                        Text(
                            "Listen",
                            color = TextDim,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier
                                .clip(RoundedCornerShape(8.dp))
                                .clickable { vm.replaySpeech() }
                                .padding(horizontal = 6.dp, vertical = 2.dp),
                        )
                    }
                    if (isLast && !m.streaming && m.error) {
                        Text(
                            "Retry",
                            color = Accent,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier
                                .clip(RoundedCornerShape(8.dp))
                                .clickable { vm.retryLast() }
                                .padding(horizontal = 8.dp, vertical = 3.dp),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun TypingDots() {
    val transition = rememberInfiniteTransition(label = "typing")
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(vertical = 3.dp)) {
        for (i in 0..2) {
            val alpha by transition.animateFloat(
                initialValue = 0.25f,
                targetValue = 1f,
                animationSpec = infiniteRepeatable(
                    animation = tween(460, delayMillis = i * 130),
                    repeatMode = RepeatMode.Reverse,
                ),
                label = "dot$i",
            )
            Box(
                Modifier
                    .padding(horizontal = 3.dp)
                    .size(7.dp)
                    .clip(CircleShape)
                    .background(Accent.copy(alpha = alpha))
            )
        }
    }
}

@Composable
private fun ToolStrip(notes: List<ToolNote>) {
    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(50))
            .background(Color(0xFF151517))
            .border(1.dp, LineSoft, RoundedCornerShape(50))
            .padding(horizontal = 12.dp, vertical = 7.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val transition = rememberInfiniteTransition(label = "tool")
        val pulse by transition.animateFloat(
            initialValue = 0.3f,
            targetValue = 1f,
            animationSpec = infiniteRepeatable(tween(520), RepeatMode.Reverse),
            label = "toolPulse",
        )
        Box(Modifier.size(7.dp).clip(CircleShape).background(Accent.copy(alpha = pulse)))
        Spacer(Modifier.width(8.dp))
        Text(
            text = notes.firstOrNull()?.display?.ifBlank { "Working…" } ?: "Working…",
            color = TextDim,
            fontSize = 12.sp,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

/* ============================================================
   Memory
   ============================================================ */
@Composable
private fun MemoryTab(vm: NikoViewModel) {
    var searchDraft by remember { mutableStateOf(vm.memQuery) }
    var addDraft by remember { mutableStateOf("") }
    var pendingFact by remember { mutableStateOf<FactItem?>(null) }
    var pendingSummary by remember { mutableStateOf<SummaryItem?>(null) }
    val mem = vm.memory

    Column(Modifier.fillMaxSize().padding(horizontal = 14.dp)) {
        Spacer(Modifier.height(8.dp))
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            StatCard("facts", mem?.stats?.facts ?: 0, Modifier.weight(1f))
            StatCard("summaries", mem?.stats?.summaries ?: 0, Modifier.weight(1f))
            StatCard("messages", mem?.stats?.messages ?: 0, Modifier.weight(1f))
            StatCard("devices", mem?.stats?.devices ?: 0, Modifier.weight(1f))
        }
        Spacer(Modifier.height(10.dp))
        val note = when {
            mem != null -> "Context window ${mem.stats.contextTokens} tokens · ${mem.stats.unsummarized} messages in the working window · older turns are summarized, never deleted, and stay searchable."
            !vm.serverOk -> "Memory is unavailable while the server is offline."
            else -> "Loading memory…"
        }
        Text(
            text = note,
            color = TextDim,
            fontSize = 11.5.sp,
            lineHeight = 16.sp,
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(12.dp))
                .background(Color(0xFF151517))
                .border(1.dp, LineSoft, RoundedCornerShape(12.dp))
                .padding(horizontal = 12.dp, vertical = 9.dp),
        )
        Spacer(Modifier.height(10.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            GlassField(
                value = searchDraft,
                onChange = { searchDraft = it },
                placeholder = "Search memories…",
                modifier = Modifier.weight(1f),
                imeAction = ImeAction.Search,
                onDone = { vm.loadMemory(searchDraft) },
            )
            Spacer(Modifier.width(8.dp))
            PillButton("Search") { vm.loadMemory(searchDraft) }
        }
        Spacer(Modifier.height(8.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            GlassField(
                value = addDraft,
                onChange = { if (it.length <= 400) addDraft = it },
                placeholder = "Teach NIKO something to remember…",
                modifier = Modifier.weight(1f),
                imeAction = ImeAction.Done,
                onDone = {
                    val t = addDraft.trim()
                    if (t.length >= 2) {
                        addDraft = ""
                        vm.addMemory(t)
                    }
                },
            )
            Spacer(Modifier.width(8.dp))
            PillButton("Remember", accent = true, enabled = addDraft.trim().length >= 2) {
                val t = addDraft.trim()
                addDraft = ""
                vm.addMemory(t)
            }
        }
        Spacer(Modifier.height(4.dp))
        LazyColumn(
            modifier = Modifier.weight(1f).fillMaxWidth(),
            contentPadding = PaddingValues(bottom = 16.dp),
        ) {
            item { SectionHeader("Facts", "${mem?.facts?.size ?: 0} shown") }
            val facts = mem?.facts ?: emptyList()
            if (facts.isEmpty()) {
                item {
                    EmptyNote(
                        when {
                            vm.memBusy || (mem == null && vm.serverOk) -> "Loading…"
                            vm.memQuery.isNotBlank() -> "No memories match \"${vm.memQuery}\"."
                            else -> "Nothing remembered yet. Talk to NIKO or add a memory above."
                        }
                    )
                }
            }
            items(facts, key = { "f${it.id}" }) { f ->
                FactCard(f) { pendingFact = f }
            }
            item { SectionHeader("Conversation summaries", "${mem?.summaries?.size ?: 0}") }
            val sums = mem?.summaries ?: emptyList()
            if (sums.isEmpty()) {
                item { EmptyNote("Older turns are compressed into summaries automatically when the context fills up. Raw messages are never deleted.") }
            }
            items(sums, key = { "s${it.id}" }) { s ->
                SummaryCard(s) { pendingSummary = s }
            }
        }
    }

    pendingFact?.let { f ->
        AlertDialog(
            onDismissRequest = { pendingFact = null },
            title = { Text("Forget this memory?", color = TextMain, fontWeight = FontWeight.SemiBold, fontSize = 17.sp) },
            text = { Text(f.text, color = TextDim, fontSize = 14.sp, lineHeight = 20.sp) },
            confirmButton = {
                TextButton(onClick = {
                    vm.deleteFact(f.id)
                    pendingFact = null
                }) { Text("Forget", color = Color(0xFFFF8C8C), fontWeight = FontWeight.SemiBold) }
            },
            dismissButton = {
                TextButton(onClick = { pendingFact = null }) { Text("Cancel", color = TextDim) }
            },
            containerColor = Color(0xFF151517),
            shape = RoundedCornerShape(22.dp),
        )
    }
    pendingSummary?.let { s ->
        AlertDialog(
            onDismissRequest = { pendingSummary = null },
            title = { Text("Delete this summary?", color = TextMain, fontWeight = FontWeight.SemiBold, fontSize = 17.sp) },
            text = {
                Text(
                    "The compressed summary is removed from future context. Raw messages are kept.",
                    color = TextDim,
                    fontSize = 14.sp,
                    lineHeight = 20.sp,
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    vm.deleteSummary(s.id)
                    pendingSummary = null
                }) { Text("Delete", color = Color(0xFFFF8C8C), fontWeight = FontWeight.SemiBold) }
            },
            dismissButton = {
                TextButton(onClick = { pendingSummary = null }) { Text("Cancel", color = TextDim) }
            },
            containerColor = Color(0xFF151517),
            shape = RoundedCornerShape(22.dp),
        )
    }
}

@Composable
private fun StatCard(label: String, value: Int, modifier: Modifier = Modifier) {
    Column(
        modifier = modifier
            .clip(RoundedCornerShape(14.dp))
            .background(Color(0xFF151517))
            .border(1.dp, LineSoft, RoundedCornerShape(14.dp))
            .padding(vertical = 10.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(value.toString(), color = TextMain, fontSize = 18.sp, fontWeight = FontWeight.Bold)
        Text(label.uppercase(), color = TextFaint, fontSize = 9.5.sp, letterSpacing = 1.sp, maxLines = 1)
    }
}

@Composable
private fun SectionHeader(title: String, trailing: String) {
    Row(
        modifier = Modifier.fillMaxWidth().padding(top = 14.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(title.uppercase(), color = TextDim, fontSize = 11.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.2.sp)
        Spacer(Modifier.weight(1f))
        Text(trailing.uppercase(), color = TextFaint, fontSize = 10.sp, letterSpacing = 1.sp)
    }
}

@Composable
private fun EmptyNote(text: String) {
    Text(
        text = text,
        color = TextFaint,
        fontSize = 12.sp,
        lineHeight = 17.sp,
        modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp),
    )
}

@Composable
private fun FactCard(f: FactItem, onForget: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 4.dp)
            .clip(RoundedCornerShape(14.dp))
            .background(Color(0xFF151517))
            .border(1.dp, LineSoft, RoundedCornerShape(14.dp))
            .padding(start = 13.dp, top = 10.dp, bottom = 10.dp, end = 2.dp),
        verticalAlignment = Alignment.Top,
    ) {
        Column(Modifier.weight(1f)) {
            Text(f.text, color = TextMain, fontSize = 14.sp, lineHeight = 19.sp)
            Spacer(Modifier.height(6.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    f.kind.uppercase(),
                    color = Accent,
                    fontSize = 9.5.sp,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = 0.8.sp,
                    modifier = Modifier
                        .clip(RoundedCornerShape(50))
                        .background(Color(0x1F7CF29C))
                        .padding(horizontal = 8.dp, vertical = 3.dp),
                )
                Spacer(Modifier.width(8.dp))
                val recalled = if (f.useCount > 0) "  recalled ${f.useCount}×" else ""
                Text("importance ${(f.importance * 100).roundToInt()}%$recalled", color = TextFaint, fontSize = 11.sp)
            }
        }
        Box(
            modifier = Modifier.size(36.dp).clip(CircleShape).clickable { onForget() },
            contentAlignment = Alignment.Center,
        ) {
            Text("✕", color = TextFaint, fontSize = 12.sp)
        }
    }
}

@Composable
private fun SummaryCard(s: SummaryItem, onDelete: () -> Unit) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 4.dp)
            .clip(RoundedCornerShape(14.dp))
            .background(Color(0xFF151517))
            .border(1.dp, LineSoft, RoundedCornerShape(14.dp))
            .padding(start = 13.dp, top = 10.dp, bottom = 10.dp, end = 2.dp),
    ) {
        Row(verticalAlignment = Alignment.Top) {
            Column(Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        "LEVEL ${s.level}",
                        color = Teal,
                        fontSize = 9.5.sp,
                        fontWeight = FontWeight.Bold,
                        letterSpacing = 0.8.sp,
                        modifier = Modifier
                            .clip(RoundedCornerShape(50))
                            .background(Color(0x221FD9C2))
                            .padding(horizontal = 8.dp, vertical = 3.dp),
                    )
                    Spacer(Modifier.width(8.dp))
                    Text("messages #${s.firstMessageId}–#${s.lastMessageId}", color = TextFaint, fontSize = 11.sp)
                }
                Spacer(Modifier.height(6.dp))
                Text(s.content, color = TextMain.copy(alpha = 0.92f), fontSize = 13.5.sp, lineHeight = 19.sp)
            }
            Box(
                modifier = Modifier.size(36.dp).clip(CircleShape).clickable { onDelete() },
                contentAlignment = Alignment.Center,
            ) {
                Text("✕", color = TextFaint, fontSize = 12.sp)
            }
        }
    }
}

/* ============================================================
   Settings
   ============================================================ */
@Composable
private fun SettingsTab(vm: NikoViewModel) {
    var urlDraft by remember(vm.serverUrl) { mutableStateOf(vm.serverUrl) }
    var tokenDraft by remember { mutableStateOf(vm.token) }
    var profileDraft by remember(vm.profile) { mutableStateOf(vm.profile) }
    var bgDraft by remember(vm.bgColor) { mutableStateOf(vm.bgColor) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 14.dp)
    ) {
        Spacer(Modifier.height(6.dp))
        GroupTitle("Connection")
        FieldLabel("Server URL")
        Row(verticalAlignment = Alignment.CenterVertically) {
            GlassField(
                value = urlDraft,
                onChange = { urlDraft = it },
                placeholder = "http://192.168.1.20:8787",
                modifier = Modifier.weight(1f),
                keyboardType = KeyboardType.Uri,
                imeAction = ImeAction.Done,
                onDone = { vm.updateServerUrl(urlDraft); vm.testConnection() },
            )
            Spacer(Modifier.width(6.dp))
            PillButton(if (vm.discovering) "Finding…" else "Discover", enabled = !vm.discovering) { vm.discoverServers() }
        }
        Spacer(Modifier.height(8.dp))
        val ok = vm.settingsOk
        Text(
            text = vm.settingsStatus,
            color = when (ok) {
                true -> Accent
                false -> Color(0xFFFFA08F)
                null -> TextDim
            },
            fontSize = 12.sp,
            lineHeight = 17.sp,
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(12.dp))
                .background(Color(0xFF151517))
                .border(
                    1.dp,
                    when (ok) {
                        true -> Color(0x337CF29C)
                        false -> Color(0x33FF8C7A)
                        null -> LineSoft
                    },
                    RoundedCornerShape(12.dp),
                )
                .padding(horizontal = 12.dp, vertical = 10.dp),
        )
        Spacer(Modifier.height(10.dp))
        FieldLabel("Access token (optional — only if your server sets NIKO_TOKEN)")
        GlassField(
            value = tokenDraft,
            onChange = { tokenDraft = it },
            placeholder = "Leave empty if no token",
            modifier = Modifier.fillMaxWidth(),
            password = true,
            imeAction = ImeAction.Done,
        )
        Spacer(Modifier.height(10.dp))
        FieldLabel("Memory profile")
        GlassField(
            value = profileDraft,
            onChange = { profileDraft = it },
            placeholder = "owner",
            modifier = Modifier.fillMaxWidth(),
            imeAction = ImeAction.Done,
        )
        Spacer(Modifier.height(4.dp))
        Text(
            "Use the same profile on every device to share one memory. Use different profiles to keep memories separate.",
            color = TextFaint,
            fontSize = 11.5.sp,
            lineHeight = 16.sp,
        )
        Spacer(Modifier.height(10.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            PillButton("Save & Test", accent = true) {
                vm.updateServerUrl(urlDraft)
                if (tokenDraft.trim() != vm.token) vm.updateToken(tokenDraft)
                val cleanProfile = profileDraft.trim().filter { it.isLetterOrDigit() || it == '_' || it == '-' }.take(40)
                if (cleanProfile.isNotEmpty() && cleanProfile != vm.profile) vm.updateProfile(cleanProfile)
                vm.testConnection()
            }
            Spacer(Modifier.width(10.dp))
            Text(
                "Applies URL, token and profile, then checks the server.",
                color = TextFaint,
                fontSize = 11.sp,
                lineHeight = 15.sp,
                modifier = Modifier.weight(1f),
            )
        }

        GroupTitle("Voice")
        ToggleRow("Speak replies aloud (TTS)", vm.autoSpeak) { vm.updateAutoSpeak(it) }
        val rateText = (((vm.speechRate * 100).roundToInt()).toFloat() / 100f).toString()
        FieldLabel("Speech rate · ${rateText}×")
        Slider(
            value = vm.speechRate,
            onValueChange = { vm.updateSpeechRate(it) },
            valueRange = 0.7f..1.4f,
            steps = 13,
            colors = SliderDefaults.colors(
                thumbColor = Accent,
                activeTrackColor = Accent,
                inactiveTrackColor = Color(0xFF2A2A2E),
                activeTickColor = Color(0x3305210F),
                inactiveTickColor = Color(0x33FFFFFF),
            ),
        )
        val pitchText = (((vm.voicePitch * 100).roundToInt()).toFloat() / 100f).toString()
        FieldLabel("Voice depth · ${pitchText} (lower = deeper)")
        Slider(
            value = vm.voicePitch,
            onValueChange = { vm.updateVoicePitch(it) },
            valueRange = 0.4f..1.3f,
            steps = 17,
            colors = nikoSliderColors(),
        )
        ToggleRow("Show captions on screen", vm.captions) { vm.updateCaptions(it) }
        Text(
            "NIKO speaks deep and calm like in the series: automatic mode prefers a male system voice in your language, and lower depth makes it deeper. Tap the bubble to talk; tap again while listening or speaking to stop.",
            color = TextFaint,
            fontSize = 11.5.sp,
            lineHeight = 16.sp,
        )

        GroupTitle("Appearance")
        FieldLabel("Background color · ${vm.bgColor}")
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            for (hex in listOf("#000000", "#0a0a0c", "#12161c", "#0b1424", "#0d1512", "#1a1114")) {
                ColorSwatch(hex = hex, selected = vm.bgColor.equals(hex, ignoreCase = true)) { vm.updateBgColor(hex) }
            }
        }
        Spacer(Modifier.height(8.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            GlassField(
                value = bgDraft,
                onChange = { bgDraft = it },
                placeholder = "#000000",
                modifier = Modifier.weight(1f),
                imeAction = ImeAction.Done,
                onDone = { if (vm.updateBgColor(bgDraft)) bgDraft = vm.bgColor },
            )
            Spacer(Modifier.width(6.dp))
            PillButton("Set") {
                if (vm.updateBgColor(bgDraft)) bgDraft = vm.bgColor else vm.showToast("Enter a hex color like #000000")
            }
        }
        Spacer(Modifier.height(10.dp))
        FieldLabel("Ambient glow · ${(vm.ambientGlow * 100).roundToInt()}%")
        Slider(
            value = vm.ambientGlow,
            onValueChange = { vm.updateAmbientGlow(it) },
            valueRange = 0f..1f,
            steps = 19,
            colors = nikoSliderColors(),
        )
        FieldLabel("Visualizer motion · ${(vm.vizStrength * 100).roundToInt()}%")
        Slider(
            value = vm.vizStrength,
            onValueChange = { vm.updateVizStrength(it) },
            valueRange = 0f..1f,
            steps = 19,
            colors = nikoSliderColors(),
        )
        ToggleRow("Visualizer follows NIKO's mood", vm.vizColorMode != "custom") { auto ->
            vm.updateVizColorMode(if (auto) "auto" else "custom")
        }
        FieldLabel(if (vm.vizColorMode == "custom") "Fixed visualizer color" else "Or pick a fixed visualizer color")
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            for (hex in listOf("#7cf29c", "#35e0c4", "#5ab8ff", "#ffc65c", "#ff7a90", "#eaf6ff")) {
                ColorSwatch(hex = hex, selected = vm.vizColorMode == "custom" && vm.vizColor.equals(hex, ignoreCase = true)) { vm.updateVizColor(hex) }
            }
        }
        Spacer(Modifier.height(6.dp))
        Text(
            "Solid black by default — pick any background color, raise ambient glow for a soft aura around the bubble, and lower visualizer motion for a calmer, fainter pulse. Offline always shows gray.",
            color = TextFaint,
            fontSize = 11.5.sp,
            lineHeight = 16.sp,
        )

        GroupTitle("About")
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(14.dp))
                .background(Color(0xFF151517))
                .border(1.dp, LineSoft, RoundedCornerShape(14.dp))
                .padding(14.dp),
        ) {
            Text("NIKO — Nero Integrated Knowledge Observer", color = TextMain, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
            Spacer(Modifier.height(6.dp))
            Text(
                "A local-first AI companion inspired by NIKO from the Turkish series Taşacak Bu Deniz. Runs on your own hardware with a local LLM, remembers what matters across sessions, and can search the web when you ask.",
                color = TextDim,
                fontSize = 12.5.sp,
                lineHeight = 18.sp,
            )
            Spacer(Modifier.height(8.dp))
            val serverVersion = vm.health?.version ?: "—"
            Text("Android v0.1.0 · server v$serverVersion · device ${vm.deviceName}", color = TextFaint, fontSize = 11.sp)
        }
        Spacer(Modifier.height(18.dp))
    }
}

/* ============================================================
   Shared UI atoms
   ============================================================ */
@Composable
private fun PillButton(
    text: String,
    accent: Boolean = false,
    enabled: Boolean = true,
    onClick: () -> Unit,
) {
    val bg = if (accent) {
        Brush.horizontalGradient(listOf(AccentBright, AccentDeep))
    } else {
        Brush.horizontalGradient(listOf(Color(0xFF232327), Color(0xFF1A1A1D)))
    }
    val shape = RoundedCornerShape(50)
    Box(
        modifier = Modifier
            .clip(shape)
            .background(bg, shape)
            .border(1.dp, if (accent) Color(0x55FFFFFF) else LineSoft, shape)
            .clickable(enabled = enabled) { onClick() }
            .padding(horizontal = 15.dp, vertical = 10.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = text,
            color = if (enabled) (if (accent) OnAccent else TextMain) else TextFaint,
            fontSize = 13.sp,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
        )
    }
}

@Composable
private fun GlassField(
    value: String,
    onChange: (String) -> Unit,
    placeholder: String,
    modifier: Modifier = Modifier,
    password: Boolean = false,
    keyboardType: KeyboardType = KeyboardType.Text,
    imeAction: ImeAction = ImeAction.Done,
    onDone: (() -> Unit)? = null,
) {
    BasicTextField(
        value = value,
        onValueChange = onChange,
        singleLine = true,
        textStyle = TextStyle(color = TextMain, fontSize = 14.sp),
        cursorBrush = SolidColor(Accent),
        visualTransformation = if (password) PasswordVisualTransformation() else VisualTransformation.None,
        keyboardOptions = KeyboardOptions(
            keyboardType = if (password) KeyboardType.Password else keyboardType,
            imeAction = imeAction,
        ),
        keyboardActions = KeyboardActions(
            onDone = { onDone?.invoke() },
            onSearch = { onDone?.invoke() },
            onSend = { onDone?.invoke() },
        ),
        modifier = modifier,
        decorationBox = { inner ->
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(FieldBg)
                    .border(1.dp, LineSoft, RoundedCornerShape(12.dp))
                    .padding(horizontal = 12.dp, vertical = 11.dp)
            ) {
                if (value.isEmpty()) {
                    Text(placeholder, color = TextFaint, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                inner()
            }
        },
    )
}

@Composable
private fun ToggleRow(label: String, checked: Boolean, onChange: (Boolean) -> Unit) {
    Row(
        modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, color = TextMain, fontSize = 14.sp, modifier = Modifier.weight(1f))
        Switch(
            checked = checked,
            onCheckedChange = onChange,
            colors = SwitchDefaults.colors(
                checkedThumbColor = Color(0xFF05210F),
                checkedTrackColor = Accent,
                checkedBorderColor = Accent,
                uncheckedThumbColor = TextDim,
                uncheckedTrackColor = Color(0xFF333338),
                uncheckedBorderColor = LineSoft,
            ),
        )
    }
}

@Composable
private fun nikoSliderColors() = SliderDefaults.colors(
    thumbColor = Accent,
    activeTrackColor = Accent,
    inactiveTrackColor = Color(0xFF2A2A2E),
    activeTickColor = Color(0x3305210F),
    inactiveTickColor = Color(0x33FFFFFF),
)

@Composable
private fun ColorSwatch(hex: String, selected: Boolean, onClick: () -> Unit) {
    Box(
        modifier = Modifier
            .size(30.dp)
            .clip(CircleShape)
            .background(hexColor(hex))
            .border(if (selected) 2.dp else 1.dp, if (selected) Accent else Color(0x40FFFFFF), CircleShape)
            .clickable { onClick() }
    )
}

@Composable
private fun GroupTitle(text: String) {
    Text(
        text = text.uppercase(),
        color = TextDim,
        fontSize = 11.sp,
        fontWeight = FontWeight.Bold,
        letterSpacing = 1.4.sp,
        modifier = Modifier.padding(top = 16.dp, bottom = 6.dp),
    )
}

@Composable
private fun FieldLabel(text: String) {
    Text(text, color = TextDim, fontSize = 12.sp, modifier = Modifier.padding(bottom = 5.dp))
}

/** Renders model markdown as clean plain text (bold markers, code ticks and link syntax stripped). */
fun plainText(md: String): String {
    var s = md
    s = Regex("```([\\s\\S]*?)```").replace(s) { it.groupValues[1].trim() }
    s = Regex("!\\[([^\\]]*)\\]\\([^)]*\\)").replace(s) { it.groupValues[1] }
    s = Regex("\\[([^\\]]+)\\]\\((https?://[^\\s)]+)\\)").replace(s) { it.groupValues[1] }
    s = Regex("`([^`]+)`").replace(s) { it.groupValues[1] }
    s = Regex("(\\*\\*|__)(.+?)\\1").replace(s) { it.groupValues[2] }
    s = Regex("(?<![\\w*])[*_]([^*_\\n]+)[*_](?![\\w*])").replace(s) { it.groupValues[1] }
    s = Regex("(?m)^\\s{0,3}#{1,6}\\s+").replace(s, "")
    s = Regex("(?m)^\\s*[-*]\\s+").replace(s, "• ")
    s = Regex("(?m)^\\s*>\\s?").replace(s, "")
    return s.trim()
}
