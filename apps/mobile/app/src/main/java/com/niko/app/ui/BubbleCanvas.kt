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
import androidx.compose.ui.graphics.drawscope.clipPath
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
    "listening" -> 0.62f
    "thinking" -> 0.42f
    "speaking" -> 0.28f
    "offline" -> 0.10f
    else -> 0.24f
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
        val a = (amp.value + voice * 0.40f).coerceIn(0f, 1.5f)

        val cy: Float
        val baseR: Float
        if (compact) {
            cy = h * 0.50f
            baseR = min(w * 0.105f, h * 0.40f)
        } else {
            cy = h * 0.445f
            baseR = minOf(w * 0.27f, h * 0.175f, 150.dp.toPx())
        }
        val breathe = 1f + (0.024f * sin(t * 1.05f) + 0.012f * sin(t * 0.55f + 1.2f)) * (0.4f + vis * 0.9f)
        val r = baseR * breathe * (1f + voice * 0.045f)
        val center = Offset(cx, cy)
        val twoPi = (2.0 * PI).toFloat()
        val points = if (lowPower) 36 else 56
        val audioW = r * voice * (0.24f + vis * 0.3f)

        // Same organic 7-harmonic silhouette as the desktop renderer. While speaking, the edge
        // ripples with the live voice level instead of a separate ring around the bubble.
        fun buildBlob(path: Path, radius: Float, time: Float, ampValue: Float, phase: Float) {
            path.reset()
            val wobble = (0.38f + ampValue * 1.1f) * (0.1f + vis * 0.55f)
            val seedFactor = if (phase != 0f) 0.45f else 1f
            for (i in 0..points) {
                val th = (i.toFloat() / points) * twoPi
                val wob =
                    0.068f * sin(3f * th + time * 0.82f + phase) +
                        0.052f * sin(5f * th - time * 1.18f + phase * 2.1f) +
                        0.030f * sin(7f * th + time * 1.62f + phase * 3.3f) +
                        0.026f * sin(2f * th + time * 0.60f + phase * 0.7f) +
                        0.018f * sin(9f * th - time * 2.00f + phase * 1.4f) +
                        0.020f * sin(4f * th + time * 1.05f + phase * 4.2f) +
                        0.012f * sin(11f * th + time * 2.40f + phase * 5.1f)
                val spec = if (voice > 0.001f) {
                    (0.50f * sin(2f * th + time * 5.2f) +
                        0.35f * sin(3f * th - time * 6.8f) +
                        0.20f * sin(4f * th + time * 8.1f)) * audioW * 0.45f
                } else 0f
                val rr = radius * (1f + wobble * wob) + spec * seedFactor
                val x = cx + rr * cos(th)
                val y = cy + rr * sin(th)
                if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
            }
            path.close()
        }

        // Outer bloom / aura (two soft gradients, plus blend).
        val haloR = r * 2.55f
        drawCircle(
            brush = Brush.radialGradient(
                colorStops = arrayOf(
                    0.0f to pal.halo.copy(alpha = 0.24f * glow),
                    0.12f to pal.halo.copy(alpha = 0.24f * glow),
                    0.40f to pal.halo.copy(alpha = 0.09f * glow),
                    0.72f to pal.halo.copy(alpha = 0.028f * glow),
                    1.0f to Color.Transparent,
                ),
                center = center,
                radius = haloR,
            ),
            radius = haloR,
            center = center,
            blendMode = BlendMode.Plus,
        )
        val midGlowR = r * 1.7f
        drawCircle(
            brush = Brush.radialGradient(
                colorStops = arrayOf(
                    0.0f to pal.mid.copy(alpha = 0.15f * glow),
                    0.24f to pal.mid.copy(alpha = 0.15f * glow),
                    1.0f to Color.Transparent,
                ),
                center = center,
                radius = midGlowR,
            ),
            radius = midGlowR,
            center = center,
            blendMode = BlendMode.Plus,
        )

        // Listening sonar rings.
        if (state == "listening") {
            for (i in 0..1) {
                val phase = ((t * 0.75f) + i * 0.5f) % 1f
                drawCircle(
                    color = pal.rim.copy(alpha = 0.22f * glow * (1f - phase)),
                    radius = r * (1.18f + phase * 0.42f),
                    center = center,
                    style = Stroke(width = max(1.5f, r * 0.012f)),
                    blendMode = BlendMode.Plus,
                )
            }
        }

        // Soft back layer (skipped on low-end phones).
        if (!lowPower) {
            buildBlob(backPath, r * 1.075f, t * 0.9f, a * 1.2f, 2.4f)
            drawPath(
                path = backPath,
                brush = Brush.radialGradient(
                    colorStops = arrayOf(
                        0.0f to pal.mid.copy(alpha = 0.20f * glow),
                        0.62f to pal.dark.copy(alpha = 0.16f * glow),
                        1.0f to Color.Transparent,
                    ),
                    center = Offset(cx - r * 0.22f, cy - r * 0.28f),
                    radius = r * 1.38f,
                ),
            )
        }

        // Main organic blob.
        buildBlob(mainPath, r, t, a, 0f)
        drawPath(
            path = mainPath,
            brush = Brush.radialGradient(
                colorStops = arrayOf(
                    0.0f to pal.core.copy(alpha = 0.98f),
                    0.26f to pal.mid.copy(alpha = 0.97f),
                    0.58f to pal.mid.copy(alpha = 0.84f),
                    0.88f to pal.dark.copy(alpha = 0.90f),
                    1.0f to pal.dark.copy(alpha = 0.97f),
                ),
                center = Offset(cx - r * 0.34f, cy - r * 0.40f),
                radius = r * 1.35f,
            ),
        )

        // Depth, inner light and slow swirls, clipped to the blob.
        clipPath(mainPath) {
            val depthC = Offset(cx + r * 0.2f, cy + r * 0.26f)
            drawCircle(
                brush = Brush.radialGradient(
                    colorStops = arrayOf(
                        0.0f to pal.dark.copy(alpha = 0.62f),
                        0.55f to pal.dark.copy(alpha = 0.22f),
                        1.0f to Color.Transparent,
                    ),
                    center = depthC,
                    radius = r * 0.98f,
                ),
                radius = r * 0.98f,
                center = depthC,
            )
            val lightC = Offset(cx - r * 0.3f, cy - r * 0.35f)
            drawCircle(
                brush = Brush.radialGradient(
                    colorStops = arrayOf(
                        0.0f to pal.core.copy(alpha = 0.36f),
                        0.45f to pal.core.copy(alpha = 0.10f),
                        1.0f to Color.Transparent,
                    ),
                    center = lightC,
                    radius = r * 0.78f,
                ),
                radius = r * 0.78f,
                center = lightC,
            )
            if (!lowPower) {
                for (k in 0..2) {
                    val ang = t * (0.32f + k * 0.11f) + k * 2.1f
                    val ox = cx + cos(ang) * r * 0.4f
                    val oy = cy + sin(ang * 0.9f + 1f) * r * 0.34f
                    val rr = r * (0.36f + 0.065f * k)
                    drawCircle(
                        brush = Brush.radialGradient(
                            colors = listOf(
                                (if (k % 2 == 1) pal.core else pal.mid).copy(alpha = 0.08f),
                                pal.mid.copy(alpha = 0f),
                            ),
                            center = Offset(ox, oy),
                            radius = rr,
                        ),
                        radius = rr,
                        center = Offset(ox, oy),
                    )
                }
            }
        }

        // Luminous rim: crisp gradient stroke plus a wide soft glow.
        buildBlob(mainPath, r * 1.004f, t, a, 0f)
        drawPath(
            path = mainPath,
            brush = Brush.linearGradient(
                colorStops = arrayOf(
                    0.0f to pal.core.copy(alpha = 0.82f),
                    0.34f to pal.rim.copy(alpha = 0.22f),
                    0.66f to pal.rim.copy(alpha = 0.42f),
                    1.0f to pal.rim.copy(alpha = 0.90f),
                ),
                start = Offset(cx - r * 0.85f, cy - r * 0.85f),
                end = Offset(cx + r * 0.85f, cy + r * 0.85f),
            ),
            style = Stroke(width = max(1.6f, r * 0.034f)),
            blendMode = BlendMode.Plus,
        )
        drawPath(
            path = mainPath,
            color = pal.rim.copy(alpha = (0.09f + voice * 0.08f) * glow),
            style = Stroke(width = max(3f, r * 0.09f)),
            blendMode = BlendMode.Plus,
        )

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
