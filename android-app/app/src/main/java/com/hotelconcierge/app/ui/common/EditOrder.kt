package com.hotelconcierge.app.ui.common

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Remove
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import com.hotelconcierge.app.data.Api
import com.hotelconcierge.app.data.MenuItem
import com.hotelconcierge.app.data.Order
import com.hotelconcierge.app.data.jsonOf
import com.hotelconcierge.app.ui.pct
import com.hotelconcierge.app.ui.rupees
import com.hotelconcierge.app.ui.theme.HC
import kotlinx.coroutines.launch

private const val MAX_QUANTITY = 50

/** [line] is the order's own line; null for a dish added now. */
private data class Draft(val line: Int?, val itemId: Int?, val name: String, val price: Int, val was: Int, val qty: Int)

/**
 * Changing an order the kitchen has not accepted yet: quantities, dishes and the note. Used by the guest,
 * the kitchen and the front desk. [start] is the order as it was opened, [live] as it is now (null = gone).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun EditOrderSheet(start: Order, live: Order?, path: String, menuPath: String, onDismiss: () -> Unit, onSaved: () -> Unit) {
    val scope = rememberCoroutineScope()
    var lines by remember { mutableStateOf(start.items.map { Draft(it.line, it.menuItemId, it.name, it.unitPricePaise, it.quantity, it.quantity) }) }
    var note by remember { mutableStateOf(start.note) }
    var menu by remember { mutableStateOf<List<MenuItem>?>(null) }
    var adding by remember { mutableStateOf(false) }
    var search by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(Unit) { menu = runCatching { Api.get<List<MenuItem>>(menuPath) }.getOrDefault(emptyList()) }
    val available = menu.orEmpty().filter { it.available }
    val closed = when {
        live == null || live.status == "cancelled" -> "This order was cancelled."
        live.status != "placed" -> "The kitchen has accepted this order, so it can no longer be changed."
        live.edits != start.edits && !busy -> "This order was just changed by someone else. Please close this and open it again."
        else -> null
    }

    fun setQty(index: Int, qty: Int) {
        val l = lines[index]
        // A dish that sold out meanwhile can stay or be reduced, but not increased.
        if (qty > l.qty && l.qty >= l.was && available.none { it.id == l.itemId }) { error = "Sorry, ${l.name} is not available right now."; return }
        error = null
        lines = lines.toMutableList().also { it[index] = l.copy(qty = qty.coerceIn(0, MAX_QUANTITY)) }
    }
    fun add(item: MenuItem) {
        val index = lines.indexOfFirst { it.itemId == item.id }
        if (index >= 0) setQty(index, lines[index].qty + 1) else lines = lines + Draft(null, item.id, item.name, item.pricePaise, 0, 1)
    }

    val kept = lines.filter { it.qty > 0 }
    val total = kept.sumOf { it.price * it.qty }
    val tax = Math.round(total * start.taxPct / 100).toInt()
    val changed = lines.any { it.qty != it.was } || note.trim() != start.note

    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = HC.Surface, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.padding(horizontal = 20.dp).padding(bottom = 24.dp).verticalScroll(rememberScrollState())) {
            Text("Change order #${start.id}", style = MaterialTheme.typography.titleLarge)
            Spacer(Modifier.height(12.dp))
            lines.forEachIndexed { index, l ->
                Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(l.name, Modifier.weight(1f), color = if (l.qty == 0) HC.Muted else HC.Text, textDecoration = if (l.qty == 0) TextDecoration.LineThrough else null)
                    Stepper(l.qty) { setQty(index, it) }
                    Text(
                        if (l.qty == 0) "Removed" else rupees(l.price * l.qty), Modifier.width(80.dp), textAlign = TextAlign.End,
                        fontWeight = FontWeight.SemiBold, color = if (l.qty == 0) HC.Red else HC.Text,
                    )
                }
            }
            TextButton(onClick = { adding = !adding }) {
                Icon(Icons.Outlined.Add, null, Modifier.size(18.dp), tint = HC.Maroon)
                Text(if (adding) "  Hide the menu" else "  Add another dish", color = HC.Maroon)
            }
            if (adding) {
                Field(search, { search = it }, "Search the menu")
                val found = available.filter { search.isBlank() || "${it.name} ${it.category}".contains(search.trim(), ignoreCase = true) }
                Column(Modifier.heightIn(max = 240.dp).verticalScroll(rememberScrollState())) {
                    if (menu != null && found.isEmpty()) Text("No dish found.", color = HC.Muted, modifier = Modifier.padding(vertical = 10.dp))
                    found.forEach { item ->
                        Row(Modifier.fillMaxWidth().clickable { add(item) }.padding(vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text(item.name, Modifier.weight(1f))
                            Text(rupees(item.pricePaise), color = HC.Muted)
                            Text("ADD", color = HC.Green, fontWeight = FontWeight.ExtraBold, modifier = Modifier.padding(start = 14.dp, end = 4.dp))
                        }
                        HorizontalDivider(color = HC.Border)
                    }
                }
            }
            Spacer(Modifier.height(10.dp))
            QuickTexts("food", note, { note = it }, 300, "Common cooking instructions")
            Spacer(Modifier.height(8.dp))
            Field(note, { note = it.take(300) }, "Any instructions?", placeholder = "e.g. less spicy, no onion", singleLine = false)
            if (tax > 0) {
                Row(Modifier.fillMaxWidth().padding(top = 12.dp)) {
                    Text("GST ${pct(start.taxPct)}%", Modifier.weight(1f), color = HC.Muted)
                    Text(rupees(tax), color = HC.Muted)
                }
            }
            Row(Modifier.fillMaxWidth().padding(vertical = 14.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("New total (on the room bill)", Modifier.weight(1f), color = HC.Muted)
                Text(rupees(total + tax), style = MaterialTheme.typography.titleLarge)
            }
            ErrorText(closed ?: error ?: if (kept.isEmpty()) "Nothing is left in the order. To stop it completely, close this and use Cancel order." else null)
            Spacer(Modifier.height(8.dp))
            PrimaryButton(
                "Save changes", loading = busy, enabled = changed && kept.isNotEmpty() && closed == null, modifier = Modifier.fillMaxWidth(),
                onClick = {
                    scope.launch {
                        busy = true
                        error = null
                        val items = kept.map { if (it.line != null) mapOf("line" to it.line, "quantity" to it.qty) else mapOf("id" to it.itemId, "quantity" to it.qty) }
                        runCatching { Api.send("PUT", path, jsonOf("items" to items, "note" to note.trim(), "edits" to start.edits)) }
                            .onSuccess { onSaved() }
                            .onFailure { error = it.message }
                        busy = false
                    }
                },
            )
        }
    }
}

@Composable
fun Stepper(qty: Int, onQty: (Int) -> Unit) {
    Row(Modifier.clip(RoundedCornerShape(10.dp)).background(HC.Green), verticalAlignment = Alignment.CenterVertically) {
        Icon(Icons.Outlined.Remove, "Remove one", tint = Color.White, modifier = Modifier.clickable { onQty(qty - 1) }.padding(8.dp).size(16.dp))
        Text("$qty", color = Color.White, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = 4.dp))
        Icon(Icons.Outlined.Add, "Add one", tint = Color.White, modifier = Modifier.clickable { onQty(qty + 1) }.padding(8.dp).size(16.dp))
    }
}
