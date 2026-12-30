package com.hotelconcierge.app.service

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import com.hotelconcierge.app.R
import com.hotelconcierge.app.data.AutopilotHandled
import com.hotelconcierge.app.data.DutyChange
import com.hotelconcierge.app.data.HkAlert
import com.hotelconcierge.app.data.Live
import com.hotelconcierge.app.data.LiveEvent
import com.hotelconcierge.app.data.Message
import com.hotelconcierge.app.data.Order
import com.hotelconcierge.app.data.ServiceRequest
import com.hotelconcierge.app.data.Session
import com.hotelconcierge.app.data.SessionStore
import com.hotelconcierge.app.data.decode
import com.hotelconcierge.app.data.loadDuty
import com.hotelconcierge.app.ui.DEPARTMENTS
import com.hotelconcierge.app.ui.ROLES
import com.hotelconcierge.app.ui.requestKind
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * "On duty" mode for staff: while someone is logged in, this service keeps the
 * live connection open (with a small permanent notification) and turns new
 * work into alerts, even when the app is closed or the phone is in a pocket.
 */
class OnDutyService : Service() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var listening: Job? = null
    private val pendingChatAlerts = mutableMapOf<Int, Job>()

    /** The small permanent notification: whether this phone rings for new work. */
    private fun statusNotification(session: Session.Staff?): android.app.Notification {
        val off = SessionStore.duty.value == "off"
        return NotificationCompat.Builder(this, Alerts.DUTY_CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_bell)
            .setContentTitle(session?.let { "${if (off) "Off duty" else "On duty"} · ${it.name}" } ?: "Hotel Concierge")
            .setContentText(session?.let { if (off) "No alerts. Open the app to go on duty." else "${ROLES[it.role] ?: it.role}: you'll be alerted about new work" } ?: "Logged out")
            .setOngoing(true)
            .setContentIntent(Alerts.openAppIntent(this))
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .build()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val session = SessionStore.session.value as? Session.Staff
        // Android requires this right after startForegroundService(), even if we stop at once
        // (e.g. the saved login expired a moment ago); skipping it crashes the app.
        val type = if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0
        ServiceCompat.startForeground(this, NOTIFICATION_ID, statusNotification(session), type)
        if (session == null) {
            stopOnDuty()
            return START_NOT_STICKY
        }

        if (listening == null) {
            listening = scope.launch { Live.events.collect { handle(it) } }
            scope.launch {
                SessionStore.duty.collect {
                    val staff = SessionStore.session.value as? Session.Staff ?: return@collect
                    if (Alerts.canNotify(this@OnDutyService)) {
                        getSystemService(android.app.NotificationManager::class.java).notify(NOTIFICATION_ID, statusNotification(staff))
                    }
                }
            }
            // However the login ends (log out, expired, code changed), stop being "on duty".
            scope.launch { SessionStore.session.collect { if (it !is Session.Staff) stopOnDuty() } }
        }
        Live.connect(session)
        return START_STICKY // restarted by Android after low memory; reconnects from the saved login
    }

    private fun stopOnDuty() {
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    // Off duty: the phone stays silent. The connection stays, so going on duty works at once,
    // also when a manager switches it from another phone.
    private val silent get() = SessionStore.duty.value == "off"

    private fun alert(title: String, body: String) { if (!silent) Alerts.staffAlert(this, title, body) }

    /** Late work is pinged again and again: each time it replaces its own notification, in red. */
    private fun late(level: Int, title: String, body: String, key: String) {
        if (!silent) Alerts.staffAlert(this, "${if (level >= 2) "Urgent" else "Late"}: $title", body, key)
    }

    /** Accepted, done or cancelled: take the red notification away. */
    private fun settled(key: String) = Alerts.clear(this, key)

    private fun handle(event: LiveEvent) {
        val session = SessionStore.session.value as? Session.Staff ?: return
        when (event.name) {
            // Guest chat: wait 2 s. If the autopilot answers it, nobody is disturbed.
            "message:new" -> {
                val m = event.decode<Message>() ?: return
                if (!session.isDesk || m.sender != "guest" || m.requestId != null) return
                pendingChatAlerts.remove(m.stayId)?.cancel()
                pendingChatAlerts[m.stayId] = scope.launch {
                    delay(2_000)
                    pendingChatAlerts.remove(m.stayId)
                    alert("New guest message", m.body.take(120))
                }
            }
            "autopilot:handled" -> {
                val h = event.decode<AutopilotHandled>() ?: return
                if (h.action in setOf("answer", "request", "menu", "greeting", "thanks")) pendingChatAlerts.remove(h.stayId)?.cancel()
            }
            "request:new" -> {
                val q = event.decode<ServiceRequest>() ?: return
                val what = "${requestKind(q.type).label} · Room ${q.roomNumber}"
                if (q.assignedTo == session.id) alert("For you: $what", listOf(q.details, q.assignNote).filter { it.isNotBlank() }.joinToString(". ").ifBlank { "Please accept it" })
                else alert(what, q.declineNote.ifBlank { q.details }.ifBlank { "New ${DEPARTMENTS[q.department]} task" })
            }
            "request:escalated" -> {
                val q = event.decode<ServiceRequest>() ?: return
                val why = if (q.status == "in_progress" && q.assignedTo == session.id) "You accepted it, but it is not done" else q.why.ifBlank { "Not accepted yet" }
                late(q.alertLevel, "Room ${q.roomNumber}", "${requestKind(q.type).label}. $why", "request-${q.id}")
            }
            "request:updated" -> event.decode<ServiceRequest>()?.let { settled("request-${it.id}") }
            // Changed but still not accepted: the late notification stays.
            "order:updated" -> event.decode<Order>()?.let { if (it.status != "placed") settled("order-${it.id}") }
            "order:changed" -> {
                val o = event.decode<Order>() ?: return
                if (o.byStaffId == session.id) return
                alert("Order ${if (o.status == "cancelled") "cancelled" else "changed"} · Room ${o.roomNumber}", "#${o.id}: ${o.change}${if (o.byGuest) " (by the guest)" else ""}")
            }
            "order:new" -> {
                val o = event.decode<Order>() ?: return
                alert("New order · Room ${o.roomNumber}", o.items.joinToString(", ") { "${it.quantity}× ${it.name}" })
            }
            "order:escalated" -> {
                val o = event.decode<Order>() ?: return
                late(o.alertLevel, "Room ${o.roomNumber}", "Order #${o.id}. ${o.why.ifBlank { "Not accepted yet" }}", "order-${o.id}")
            }
            "payment:submitted" -> {
                val p = event.decode<com.hotelconcierge.app.data.PendingPayment>() ?: return
                if (session.isDesk) alert("UPI payment · Room ${p.roomNumber}", "${p.guestName} says they paid ${com.hotelconcierge.app.ui.rupees(p.amountPaise)}. Check your UPI app and confirm in Bills.")
            }
            "table:booked" -> {
                val t = event.decode<com.hotelconcierge.app.data.TableBooking>() ?: return
                if (session.isDesk || session.role == "kitchen") {
                    alert("Table booked · Room ${t.roomNumber}", "${t.partySize} people, ${com.hotelconcierge.app.ui.dayLong(t.startLocal.take(10))} ${com.hotelconcierge.app.ui.time12(t.startLocal.substring(11))}")
                }
            }
            "vehicle:booked" -> {
                val v = event.decode<com.hotelconcierge.app.data.VehicleBooking>() ?: return
                if (session.isDesk) alert("Vehicle booked · Room ${v.roomNumber}", "${v.vehicle.name.ifBlank { v.vehicle.type }}, ${com.hotelconcierge.app.ui.rangeLabel(v.startLocal, v.endLocal)}")
            }
            "facility:booked" -> {
                val f = event.decode<com.hotelconcierge.app.data.FacilityBooking>() ?: return
                if (session.isDesk) alert("${f.name} booked · Room ${f.roomNumber}", "${com.hotelconcierge.app.ui.peopleLabel(f.people)}, ${com.hotelconcierge.app.ui.rangeLabel(f.startLocal, f.endLocal)}")
            }
            // The connection is (back) on: duty may have been changed on another phone meanwhile.
            "connect" -> scope.launch { loadDuty() }
            "hk:changed" -> event.decode<DutyChange>()?.let { if (it.staffId == session.id) SessionStore.setDuty(it.duty) }
            // The server decides who hears this: a housekeeper or the housekeeping manager.
            "hk:alert" -> event.decode<HkAlert>()?.let { alert(it.title, it.body) }
            "auth_failed" -> {
                SessionStore.clear(event.data?.optString("message").orEmpty().ifBlank { "Please log in again." })
                stopSelf()
            }
        }
    }

    override fun onDestroy() {
        scope.cancel()
        // Logged out: close the connection. (Still logged in = Android is just restarting us.)
        if (SessionStore.session.value !is Session.Staff) Live.disconnect()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        private const val NOTIFICATION_ID = 4210

        fun start(context: Context) {
            ContextCompat.startForegroundService(context, Intent(context, OnDutyService::class.java))
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, OnDutyService::class.java))
        }
    }
}
