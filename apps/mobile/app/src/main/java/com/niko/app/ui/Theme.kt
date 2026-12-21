package com.niko.app.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

val Navy = Color(0xFF000000)
val NavyDeep = Color(0xFF000000)
val NavyGlow = Color(0xFF101216)
val PanelBg = Color(0xFF0C0C0E)
val FieldBg = Color(0xFF151518)
val TextMain = Color(0xFFF3F5F8)
val TextDim = Color(0xFF9BA2AE)
val TextFaint = Color(0xFF6D7480)
val Accent = Color(0xFF7CF29C)
val AccentBright = Color(0xFFB7F58A)
val AccentDeep = Color(0xFF4BE08A)
val OnAccent = Color(0xFF05210F)
val LineSoft = Color(0x14FFFFFF)
val Teal = Color(0xFF35E0C4)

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
