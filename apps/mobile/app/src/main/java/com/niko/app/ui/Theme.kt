package com.niko.app.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

val Navy = Color(0xFF050C18)
val NavyDeep = Color(0xFF030812)
val NavyGlow = Color(0xFF0A1E36)
val PanelBg = Color(0xFF0A1528)
val FieldBg = Color(0xFF071226)
val TextMain = Color(0xFFEAF2FF)
val TextDim = Color(0xFF8FA3BF)
val TextFaint = Color(0xFF5F7594)
val Accent = Color(0xFF7CF29C)
val AccentBright = Color(0xFFB7F58A)
val AccentDeep = Color(0xFF4BE08A)
val OnAccent = Color(0xFF05210F)
val LineSoft = Color(0x1FFFFFFF)
val Teal = Color(0xFF1FD9C2)

private val NikoColors = darkColorScheme(
    primary = Accent,
    onPrimary = OnAccent,
    secondary = Teal,
    background = Navy,
    onBackground = TextMain,
    surface = PanelBg,
    onSurface = TextMain,
    surfaceVariant = PanelBg,
    onSurfaceVariant = TextDim,
)

@Composable
fun NikoTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = NikoColors, content = content)
}
