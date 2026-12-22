package com.niko.app.ui

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.unit.dp
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

data class Pal(val core: Color, val mid: Color, val dark: Color, val rim: Color, val halo: Color)

val MoodPalettes: Map<String, Pal> = mapOf(
    "calm" to Pal(Color(0xFFC8FF7A), Color(0xFF45E06A), Color(0xFF0B7A55), Color(0xFFD9FF7C), Color(0xFF1FD9C2)),
    "happy" to Pal(Color(0xFFF0FF8A), Color(0xFF7FF24D), Color(0xFF1C8F3D), Color(0xFFFFF98F), Color(0xFF38F5C8)),
    "curious" to Pal(Color(0xFFC6FFF3), Color(0xFF3FE3C8), Color(0xFF0F6F7C), Color(0xFFDCFFF8), Color(0xFF6D8CFF)),
    "gentle" to Pal(Color(0xFFB4E2FF), Color(0xFF4F9DF2), Color(0xFF1B3F8A), Color(0xFFD4EDFF), Color(0xFF66E3D6)),
    "protective" to Pal(Color(0xFFFFE391), Color(0xFFF2A93B), Color(0xFF8A4A12), Color(0xFFFFF1B4), Color(0xFFFFD06E)),
    "concerned" to Pal(Color(0xFFFFB98A), Color(0xFFFF7D4A), Color(0xFF8A2E1A), Color(0xFFFFD4B0), Color(0xFFFF9E62)),
    "error" to Pal(Color(0xFFFFAAAA), Color(0xFFFF5263), Color(0xFF7C1426), Color(0xFFFFC8C8), Color(0xFFFF6F90)),
)

val StatePalettes: Map<String, Pal> = mapOf(
    "offline" to Pal(Color(0xFF7C90A8), Color(0xFF36495F), Color(0xFF141F33), Color(0xFF96ABC4), Color(0xFF465E7C)),
    "listening" to Pal(Color(0xFFE6FFFF), Color(0xFF3FE0E6), Color(0xFF0A5F7C), Color(0xFFCDFBFF), Color(0xFF39C9FF)),
    "thinking" to Pal(Color(0xFFC9FFF5), Color(0xFF3AD9CF), Color(0xFF0C6472), Color(0xFFDEFFF9), Color(0xFF647DFF)),
)

fun hexColor(hex: String, fallback: Color = Color(0xFF7CF29C)): Color {
    return try {
        Color(android.graphics.Color.parseColor(hex))
    } catch (_: Exception) {
        fallback
    }
}

fun fixedPalette(base: Color): Pal {
    fun mix(a: Color, b: Color, t: Float): Color = lerpColor(a, b, t)
    val white = Color(1f, 1f, 1f, 1f)
    val black = Color(0f, 0f, 0f, 1f)
    return Pal(
        core = mix(base, white, 0.62f),
        mid = base,
        dark = mix(base, black, 0.66f),
        rim = mix(base, white, 0.36f),
        halo = mix(base, white, 0.18f),
    )
}

private fun lerpColor(a: Color, b: Color, t: Float): Color =
    Color(
        red = a.red + (b.red - a.red) * t,
        green = a.green + (b.green - a.green) * t,
        blue = a.blue + (b.blue - a.blue) * t,
        alpha = a.alpha + (b.alpha - a.alpha) * t,
    )

fun paletteFor(state: String, mood: String, vizMode: String = "auto", vizColor: String = "#7cf29c"): Pal {
    return when (state) {
        "offline" -> StatePalettes.getValue("offline")
        "listening", "thinking" -> StatePalettes[state] ?: StatePalettes.getValue("offline")
        else -> if (vizMode == "custom") fixedPalette(hexColor(vizColor)) else MoodPalettes[mood] ?: MoodPalettes.getValue("calm")
    }
}

private fun lerpPal(a: Pal, b: Pal, t: Float): Pal {
    val s = t.coerceIn(0f, 1f).let { it * it * (3f - 2f * it) }
    return Pal(
        core = lerpColor(a.core, b.core, s),
        mid = lerpColor(a.mid, b.mid, s),
        dark = lerpColor(a.dark, b.dark, s),
        rim = lerpColor(a.rim, b.rim, s),
        halo = lerpColor(a.halo, b.halo, s),
    )
}

private fun targetAmplitude(state: String): Float = when (state) {
    "listening" -> 0.58f
    "thinking" -> 0.40f
    "speaking" -> 0.34f
    "offline" -> 0.10f
    else -> 0.22f
}

/**
 * NIKO bubble. The per-frame clock and the audio level are read inside the draw lambda only,
 * so the rest of the screen never recomposes while the bubble animates — important on low-end phones.
 */
@Composable
fun NikoBubble(
    state: String,
    mood: String,
    compact: Boolean,
    voiceLevel: () -> Float,
    modifier: Modifier = Modifier,
    intensity: Float = 0.35f,
    vizMode: String = "auto",
    vizColor: String = "#7cf29c",
    lowPower: Boolean = false,
    onTap: () -> Unit,
    onDoubleTap: () -> Unit,
) {
    val vis = intensity.coerceIn(0f, 1f)
    val target = paletteFor(state, mood, vizMode, vizColor)

    // Animated palette cross-fade.
    var palFrom by remember { mutableStateOf(target) }
    var palTo by remember { mutableStateOf(target) }
    val palT = remember { Animatable(1f) }
    LaunchedEffect(target) {
        if (target != palTo) {
            palFrom = lerpPal(palFrom, palTo, palT.value)
            palTo = target
            palT.snapTo(0f)
            palT.animateTo(1f, tween(650))
        }
    }

    // Animated energy / wobble amount.
    val amp = remember { Animatable(targetAmplitude(state)) }
    LaunchedEffect(state) {
        amp.animateTo(targetAmplitude(state), tween(550))
    }

    // Frame clock, capped to 30 fps while active and 24 fps at rest to save battery/CPU on weak phones.
    val time = remember { mutableFloatStateOf(0f) }
    LaunchedEffect(state) {
        var lastSec = 0f
        val active = state == "speaking" || state == "thinking" || state == "listening"
        val minDt = if (active) 1f / 30f else 1f / 24f
        while (true) {
            withFrameNanos { now ->
                val sec = now / 1_000_000_000f
                if (sec - lastSec >= minDt) {
                    lastSec = sec
                    time.floatValue = sec
                }
            }
        }
    }

    val mainPath = remember { Path() }
    val backPath = remember { Path() }
    val wavePath = remember { Path() }

    Canvas(
        modifier = modifier.pointerInput(Unit) {
            detectTapGestures(
                onTap = { onTap() },
                onDoubleTap = { onDoubleTap() },
            )
        }
    ) {
        val w = size.width
        val h = size.height
        val cx = w / 2f
        val t = time.floatValue
        val pal = lerpPal(palFrom, palTo, palT.value)
        val glow = 0.55f + vis * 0.5f
        val voice = if (state == "speaking") voiceLevel().coerceIn(0f, 1f) else 0f
        val a = (amp.value + voice * 0.55f).coerceIn(0f, 1.5f)

        val cy: Float
        val baseR: Float
        if (compact) {
            cy = h * 0.50f
            baseR = min(w * 0.105f, h * 0.40f)
        } else {
            cy = h * 0.445f
            baseR = minOf(w * 0.27f, h * 0.175f, 150.dp.toPx())
        }
        val breathe = (0.016f * sin(t * 1.05f) + 0.009f * sin(t * 0.55f + 1.2f)) * (0.4f + vis * 0.9f)
        val r = baseR * (1f + breathe + voice * 0.055f)
        val center = Offset(cx, cy)

        val speed = 1f + voice * 0.9f
        val wobble = (0.10f + a * 0.16f + voice * 0.10f) * (0.2f + vis * 0.8f)
        val points = if (lowPower) 36 else 56
        val twoPi = (2.0 * PI).toFloat()

        fun buildBlob(path: Path, radius: Float, phase: Float) {
            path.reset()
            for (i in 0..points) {
                val th = (i.toFloat() / points) * twoPi
                val lobes =
                    0.52f * sin(3f * th + 0.6f + phase * 0.55f + t * 0.38f * speed) +
                        0.30f * sin(5f * th + 1.4f - phase * 0.42f - t * 0.30f * speed) +
                        0.18f * sin(2f * th + 2.1f + phase * 0.30f + t * 0.22f * speed)
                val rr = radius * (1f + wobble * lobes)
                val x = cx + rr * cos(th)
                val y = cy + rr * sin(th)
                if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
            }
            path.close()
        }

        // Outer halo bloom (single gradient, plus blend).
        val haloR = r * 2.15f
        drawCircle(
            brush = Brush.radialGradient(
                colors = listOf(
                    pal.halo.copy(alpha = (0.30f + a * 0.08f) * glow),
                    pal.halo.copy(alpha = 0.07f * glow),
                    Color.Transparent,
                ),
                center = center,
                radius = haloR,
            ),
            radius = haloR,
            center = center,
            blendMode = BlendMode.Plus,
        )

        // Listening sonar rings.
        if (state == "listening") {
            for (i in 0..2) {
                val phase = ((t * 0.55f) + i / 3f) % 1f
                val ringR = r * (1.18f + phase * 0.78f)
                drawCircle(
                    color = pal.rim.copy(alpha = 0.24f * glow * (1f - phase)),
                    radius = ringR,
                    center = center,
                    style = Stroke(width = max(1.5f, r * 0.012f)),
                )
            }
        }

        // Soft back blob (skipped on low-end phones).
        if (!lowPower) {
            buildBlob(backPath, r * 1.09f, 2.4f)
            drawPath(
                path = backPath,
                brush = Brush.radialGradient(
                    colors = listOf(pal.halo.copy(alpha = 0.20f * glow), pal.mid.copy(alpha = 0.10f * glow), Color.Transparent),
                    center = Offset(cx + r * 0.06f, cy - r * 0.05f),
                    radius = r * 1.4f,
                ),
                blendMode = BlendMode.Plus,
            )
        }

        // Main blob.
        buildBlob(mainPath, r, 0f)
        drawPath(
            path = mainPath,
            brush = Brush.radialGradient(
                colorStops = arrayOf(
                    0.0f to pal.core,
                    0.42f to pal.mid,
                    1.0f to pal.dark,
                ),
                center = Offset(cx - r * 0.26f, cy - r * 0.30f),
                radius = r * 1.72f,
            ),
        )

        // Inner shading + highlight drawn as inset radial gradients (no clipPath — much cheaper on weak GPUs).
        drawCircle(
            brush = Brush.radialGradient(
                colors = listOf(pal.dark.copy(alpha = 0.42f), pal.dark.copy(alpha = 0.14f), Color.Transparent),
                center = Offset(cx + r * 0.62f, cy + r * 0.72f),
                radius = r * 1.25f,
            ),
            radius = r * 0.94f,
            center = center,
        )
        drawCircle(
            brush = Brush.radialGradient(
                colors = listOf(pal.core.copy(alpha = 0.36f), Color.Transparent),
                center = Offset(cx - r * 0.30f, cy - r * 0.34f),
                radius = r * 0.70f,
            ),
            radius = r * 0.70f,
            center = Offset(cx - r * 0.30f, cy - r * 0.34f),
            blendMode = BlendMode.Plus,
        )

        // Wide rim glow.
        drawPath(
            path = mainPath,
            color = pal.rim.copy(alpha = (0.09f + a * 0.05f) * glow),
            style = Stroke(width = max(2f, r * 0.10f)),
            blendMode = BlendMode.Plus,
        )

        // Crisp rim.
        drawPath(
            path = mainPath,
            brush = Brush.linearGradient(
                colors = listOf(pal.rim, pal.core.copy(alpha = 0.82f), pal.mid.copy(alpha = 0.78f), pal.rim),
                start = Offset(cx - r, cy - r),
                end = Offset(cx + r, cy + r),
            ),
            style = Stroke(width = max(1.6f, r * 0.036f)),
        )

        // Live voice ring: a wobbly waveform ring around the bubble driven by the actual speaking level.
        if (voice > 0.03f) {
            wavePath.reset()
            val n = if (lowPower) 40 else 64
            val ringR = r * 1.16f
            for (i in 0..n) {
                val th = (i.toFloat() / n) * twoPi
                val ampR = r * (0.03f + voice * 0.13f)
                val rr = ringR + ampR * sin(7f * th + t * 7f) * (0.55f + 0.45f * sin(3f * th - t * 4.2f))
                val x = cx + rr * cos(th)
                val y = cy + rr * sin(th)
                if (i == 0) wavePath.moveTo(x, y) else wavePath.lineTo(x, y)
            }
            wavePath.close()
            drawPath(
                path = wavePath,
                color = pal.rim.copy(alpha = (0.18f + voice * 0.34f) * (0.5f + glow * 0.5f)),
                style = Stroke(width = max(1.4f, r * 0.022f)),
                blendMode = BlendMode.Plus,
            )
        }

        // Drifting sparks.
        val sparkCount = if (lowPower) 5 else 9
        for (i in 0 until sparkCount) {
            val seed = i * 2.399963f
            val orbit = 1.15f + 0.55f * ((0.5f + 0.5f * sin(seed * 3.1f)) + 0.10f * sin(t * 0.35f + seed))
            val ang = seed * 2.3f + t * (0.05f + 0.035f * (i % 4))
            val sx = cx + cos(ang) * r * orbit
            val sy = cy + sin(ang) * r * orbit * 0.95f
            val flick = 0.35f + 0.35f * sin(t * 1.3f + i * 1.7f)
            val dotR = max(0.9f, r * 0.012f) * (1f + 0.4f * sin(seed * 5f))
            drawCircle(
                color = pal.rim.copy(alpha = flick * (0.13f + vis * 0.24f)),
                radius = dotR,
                center = Offset(sx, sy),
                blendMode = BlendMode.Plus,
            )
        }
    }
}
