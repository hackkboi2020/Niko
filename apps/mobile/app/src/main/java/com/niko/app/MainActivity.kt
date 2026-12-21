package com.niko.app

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.viewModels
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.ui.Modifier
import com.niko.app.ui.NikoApp
import com.niko.app.ui.NikoTheme
import com.niko.app.ui.Navy

class MainActivity : ComponentActivity() {
    private val vm: NikoViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            NikoTheme {
                Surface(modifier = Modifier.fillMaxSize(), color = Navy) {
                    NikoApp(vm)
                }
            }
        }
    }
}
