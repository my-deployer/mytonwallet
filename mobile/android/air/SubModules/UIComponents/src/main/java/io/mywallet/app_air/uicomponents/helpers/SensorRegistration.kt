package io.mywallet.app_air.uicomponents.helpers

import android.hardware.Sensor
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Handler
import android.os.Looper
import java.util.concurrent.Executors

/**
 * Registers sensor listeners in the background, in the order asked for: each call waits for the sensor service for
 * milliseconds, which would take a frame from the motion that starts or stops the sensor. The events still arrive on the
 * main thread, and one may arrive shortly after [unregister].
 */
internal object SensorRegistration {
    private val executor = Executors.newSingleThreadExecutor()
    private val mainHandler = Handler(Looper.getMainLooper())

    fun register(
        manager: SensorManager,
        listener: SensorEventListener,
        sensor: Sensor,
        samplingPeriodUs: Int
    ) {
        executor.execute {
            manager.registerListener(listener, sensor, samplingPeriodUs, mainHandler)
        }
    }

    fun unregister(manager: SensorManager, listener: SensorEventListener) {
        executor.execute { manager.unregisterListener(listener) }
    }
}
