package com.hotelconcierge.app.ui.common

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.hotelconcierge.app.ui.QUICK_TEXTS
import com.hotelconcierge.app.ui.hasLine
import com.hotelconcierge.app.ui.theme.HC
import com.hotelconcierge.app.ui.toggleLine

/** Dropdown of ready-made lines. Tap one to add it to the text box, tap again to take it out. */
@Composable
fun QuickTexts(kind: String, value: String, onChange: (String) -> Unit, maxLength: Int, label: String) {
    val lines = QUICK_TEXTS[kind] ?: return
    var open by remember(kind) { mutableStateOf(false) }
    val picked = lines.count { hasLine(value, it) }
    Surface(
        Modifier.fillMaxWidth(), shape = RoundedCornerShape(14.dp), color = HC.Surface, contentColor = HC.Text,
        border = BorderStroke(1.dp, if (open) HC.Green else HC.Border),
    ) {
        Column {
            Row(
                Modifier.fillMaxWidth().clickable(role = Role.DropdownList) { open = !open }.heightIn(min = 50.dp).padding(horizontal = 14.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(label, Modifier.weight(1f), fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.bodyMedium)
                if (picked > 0) {
                    StatusPill("$picked chosen", Tone.Green)
                    Spacer(Modifier.width(6.dp))
                }
                Icon(if (open) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore, if (open) "Close the list" else "Open the list", tint = HC.Green)
            }
            if (open) {
                HorizontalDivider(color = HC.Border)
                Column(Modifier.heightIn(max = 252.dp).verticalScroll(rememberScrollState())) {
                    lines.forEach { line ->
                        val on = hasLine(value, line)
                        val next = toggleLine(value, line)
                        val enabled = on || next.length <= maxLength
                        Row(
                            Modifier.fillMaxWidth().toggleable(on, enabled = enabled, role = Role.Checkbox) { onChange(next) }
                                .heightIn(min = 46.dp).padding(horizontal = 14.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Checkbox(on, null, enabled = enabled, colors = CheckboxDefaults.colors(checkedColor = HC.Green, uncheckedColor = HC.Border))
                            Spacer(Modifier.width(12.dp))
                            Text(line, color = if (enabled) HC.Text else HC.Muted, style = MaterialTheme.typography.bodyMedium)
                        }
                    }
                }
            }
        }
    }
}
