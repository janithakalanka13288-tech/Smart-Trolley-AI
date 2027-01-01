import { YOLO } from "@ultralytics/yolo";
const video = document.getElementById("video");
const canvas = document.getElementById("canvas");
const ctx = canvas.getContext("2d");

const statusText = document.getElementById("status");
const directionText = document.getElementById("direction");
const startBtn = document.getElementById("startBtn");
const connectBtn = document.getElementById("connectBtn");

// Camera switch button
const switchBtn = document.createElement("button");
switchBtn.innerText = "SWITCH CAMERA";
switchBtn.style.margin = "10px";
switchBtn.style.padding = "12px";
switchBtn.style.display = "none";
startBtn.insertAdjacentElement("afterend", switchBtn);

// Customer buttons
const activateBtn = document.createElement("button");
activateBtn.innerText = "ACTIVATE CUSTOMER";
activateBtn.style.margin = "10px";
activateBtn.style.padding = "12px";
startBtn.parentNode.appendChild(activateBtn);

const releaseBtn = document.createElement("button");
releaseBtn.innerText = "RELEASE CUSTOMER";
releaseBtn.style.margin = "10px";
releaseBtn.style.padding = "12px";
startBtn.parentNode.appendChild(releaseBtn);

// Bluetooth
const SENSOR_UUID = "6e400003-b5a3-f393-e0a9-e50e24dcca9e";

let bluetoothDevice = null;
let bluetoothCharacteristic = null;
let sensorCharacteristic = null;

async function sendCommand(command) {
    if (!bluetoothCharacteristic) return;

    try {
        const data = new TextEncoder().encode(command);
        await bluetoothCharacteristic.writeValue(data);
        console.log("Sent:", command);
    } catch (error) {
        console.error("Bluetooth Send Error:", error);
    }
}

// Receive sensor data from ESP32
function handleSensorData(event) {

    const value = new TextDecoder().decode(event.target.value);

    const [distance, leftIR, rightIR] = value.split(",").map(Number);

    console.log("Ultrasonic Distance:", distance);
    console.log("Left IR:", leftIR);
    console.log("Right IR:", rightIR);
}

// Professional voice announcement
function speak(message) {
    if (!("speechSynthesis" in window)) {
        console.log("Voice not supported");
        return;
    }

    window.speechSynthesis.cancel();

    const speech = new SpeechSynthesisUtterance(message);
    speech.lang = "en-US";
    speech.rate = 0.92;
    speech.pitch = 1.08;
    speech.volume = 1;

    const voices = window.speechSynthesis.getVoices();
    const preferredVoice = voices.find(voice =>
        /samantha|zira|female|aria|jenny|google.*english/i.test(voice.name) &&
        voice.lang.toLowerCase().startsWith("en")
    ) || voices.find(voice =>
        voice.lang.toLowerCase() === "en-us"
    );

    if (preferredVoice) {
        speech.voice = preferredVoice;
    }

    window.speechSynthesis.speak(speech);
}

// AI variables
let model = null;
let cameraStream = null;
let cameraRunning = false;
let detecting = false;
let cameraFacing = "user";

// YOLO obstacle detection
let obstacleModel = null;
let obstacleResults = [];
let obstacleDetectionRunning = false;

const OBSTACLE_CONFIDENCE = 0.30;
const OBSTACLE_DETECTION_INTERVAL = 700;

// Obstacle safety control
let obstacleDetected = false;
let obstacleStopActive = false;

const OBSTACLE_STOP_DELAY = 1000;

let positionHistory = [];
let previousDirection = "STOP";
let stableCount = 0;
let missedFrames = 0;

let smoothBox = null;
let smoothScore = null;

const CONFIDENCE = 0.50;
const LEFT_LIMIT = 0.40;
const RIGHT_LIMIT = 0.60;
const HISTORY_SIZE = 3;
const SMOOTHING = 0.55;

// Customer tracking
let selectionMode = false;
let currentPeople = [];

let targetBox = null;
let targetLocked = false;
let targetLost = false;
let targetMissedFrames = 0;
let targetAppearance = null;

const TARGET_MISS_LIMIT = 15;
const TARGET_MATCH_DISTANCE = 0.40;
const TARGET_APPEARANCE_THRESHOLD = 0.58;
const APPEARANCE_UPDATE_THRESHOLD = 0.78;

// Temporary canvas used to sample the selected person's clothing colours
const appearanceCanvas = document.createElement("canvas");
appearanceCanvas.width = 48;
appearanceCanvas.height = 64;
const appearanceCtx = appearanceCanvas.getContext("2d", {
    willReadFrequently: true
});

// Direction commands
let lastSentCommand = "";

function updateDirection(direction) {
    directionText.innerText = "DIRECTION: " + direction;

    if (direction !== lastSentCommand) {
        lastSentCommand = direction;
        sendCommand(direction);
    }
}

function resetTracking() {
    positionHistory = [];
    previousDirection = "STOP";
    stableCount = 0;
    missedFrames = 0;
    smoothBox = null;
    smoothScore = null;

    updateDirection("STOP");
}

// Load AI models
async function loadModel() {
    try {
        statusText.innerText = "Loading Human Detection Model...";
        startBtn.disabled = true;

        // Existing human detection model
        model = await cocoSsd.load({
            base: "lite_mobilenet_v2"
        });

        statusText.innerText = "Loading YOLO Obstacle Model...";

        // Load YOLO TFLite model
        obstacleModel = await YOLO.load("./yolo11n.tflite");

        console.log("Human Detection Model Ready!");
        console.log("YOLO Obstacle Model Ready!");

        statusText.innerText = "Both AI Models Ready!";
        startBtn.disabled = false;

    } catch (error) {
        console.error("AI Model Loading Error:", error);

        statusText.innerText = "AI Model Loading Failed!";
        startBtn.disabled = false;
    }
}
// Camera
async function openCamera() {
    cameraStream = await navigator.mediaDevices.getUserMedia({
        video: {
            facingMode: { ideal: cameraFacing }
        },
        audio: false
    });

    video.srcObject = cameraStream;
    await video.play();

    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;

    resetTracking();
}

async function startCamera() {
    if (!model || cameraRunning) return;

    try {
        startBtn.disabled = true;
        statusText.innerText = "Starting Camera...";

        await openCamera();

        cameraRunning = true;

        startBtn.innerText = "STOP CAMERA";
        startBtn.disabled = false;
        switchBtn.style.display = "inline-block";

        statusText.innerText = "Camera Started";

        detectPerson();

    } catch (error) {
        console.error(error);
        statusText.innerText = "Camera Access Failed!";

        startBtn.innerText = "START CAMERA";
        startBtn.disabled = false;
    }
}

// Switch camera
async function switchCamera() {
    if (!cameraRunning) return;

    try {
        switchBtn.disabled = true;
        cameraRunning = false;

        if (cameraStream) {
            cameraStream.getTracks().forEach(track => track.stop());
            cameraStream = null;
        }

        video.srcObject = null;

        while (detecting) {
            await new Promise(resolve => setTimeout(resolve, 50));
        }

        cameraFacing =
            cameraFacing === "user" ? "environment" : "user";

        await openCamera();

        cameraRunning = true;

        statusText.innerText =
            cameraFacing === "user"
                ? "Front Camera Active"
                : "Back Camera Active";

        switchBtn.disabled = false;
        detectPerson();

    } catch (error) {
        console.error(error);
        statusText.innerText = "Camera Switch Failed!";
        switchBtn.disabled = false;
    }
}

// Stop camera
function stopCamera() {
    cameraRunning = false;

    if (cameraStream) {
        cameraStream.getTracks().forEach(track => track.stop());
        cameraStream = null;
    }

    video.srcObject = null;

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    selectionMode = false;
    targetBox = null;
    targetLocked = false;
    targetLost = false;
    targetAppearance = null;
    targetMissedFrames = 0;
    currentPeople = [];

    resetTracking();

    statusText.innerText = "Camera Stopped";
    startBtn.innerText = "START CAMERA";
    startBtn.disabled = false;
    switchBtn.style.display = "none";
}

startBtn.addEventListener("click", () => {
    if (cameraRunning) {
        stopCamera();
    } else {
        startCamera();
    }
});

switchBtn.addEventListener("click", switchCamera);

// Direction calculation
function calculateDirection(centerX) {
    const position = centerX / canvas.width;

    if (position < LEFT_LIMIT) return "LEFT";
    if (position > RIGHT_LIMIT) return "RIGHT";

    return "CENTER";
}

function getStableDirection(newDirection) {
    if (newDirection === previousDirection) {
        stableCount++;
    } else {
        previousDirection = newDirection;
        stableCount = 1;
    }

    if (stableCount >= 2) {
        return newDirection;
    }

    return directionText.innerText.replace("DIRECTION: ", "");
}

// Smooth bounding box
function smoothDetection(person) {
    const [x, y, width, height] = person.bbox;

    if (smoothBox === null) {
        smoothBox = [x, y, width, height];
        smoothScore = person.score;
    } else {
        smoothBox = smoothBox.map((oldValue, index) =>
            oldValue + SMOOTHING * (
                person.bbox[index] - oldValue
            )
        );

        smoothScore += SMOOTHING * (
            person.score - smoothScore
        );
    }

    return {
        bbox: smoothBox,
        score: smoothScore
    };
}

// Draw person box
function drawPerson(person, color, label) {
    const [x, y, width, height] = person.bbox;

    ctx.strokeStyle = color;
    ctx.lineWidth = 4;
    ctx.strokeRect(x, y, width, height);

    ctx.fillStyle = color;
    ctx.font = "20px Arial";
    ctx.fillText(label, x, y > 25 ? y - 5 : 25);
}

// Build a simple clothing-colour signature from the person's central body area.
// This helps distinguish the selected customer from other detected people.
function getAppearanceSignature(person) {
    if (!video.videoWidth || !video.videoHeight) return null;

    const [x, y, width, height] = person.bbox;

    // Ignore some of the background around the person.
    const cropX = Math.max(0, x + width * 0.20);
    const cropY = Math.max(0, y + height * 0.22);
    const cropWidth = Math.min(
        video.videoWidth - cropX,
        width * 0.60
    );
    const cropHeight = Math.min(
        video.videoHeight - cropY,
        height * 0.62
    );

    if (cropWidth < 5 || cropHeight < 5) return null;

    try {
        appearanceCtx.drawImage(
            video,
            cropX, cropY, cropWidth, cropHeight,
            0, 0, appearanceCanvas.width, appearanceCanvas.height
        );

        const pixels = appearanceCtx.getImageData(
            0, 0, appearanceCanvas.width, appearanceCanvas.height
        ).data;

        const bins = 8;
        const histogram = new Array(bins * 3).fill(0);
        let count = 0;

        for (let i = 0; i < pixels.length; i += 4) {
            const r = pixels[i];
            const g = pixels[i + 1];
            const b = pixels[i + 2];

            histogram[Math.min(bins - 1, Math.floor(r / 32))]++;
            histogram[bins + Math.min(bins - 1, Math.floor(g / 32))]++;
            histogram[(bins * 2) + Math.min(bins - 1, Math.floor(b / 32))]++;
            count++;
        }

        if (count === 0) return null;

        // Normalize each colour channel separately.
        for (let channel = 0; channel < 3; channel++) {
            let channelTotal = 0;
            for (let i = 0; i < bins; i++) {
                channelTotal += histogram[channel * bins + i];
            }

            for (let i = 0; i < bins; i++) {
                const index = channel * bins + i;
                histogram[index] /= Math.max(channelTotal, 1);
            }
        }

        return histogram;
    } catch (error) {
        console.warn("Appearance sampling failed:", error);
        return null;
    }
}

// Compare two colour signatures. Result is between 0 and 1.
function compareAppearance(first, second) {
    if (!first || !second) return 0;

    let similarity = 0;

    for (let i = 0; i < first.length; i++) {
        similarity += Math.min(first[i], second[i]);
    }

    return similarity / 3;
}

// Activate customer
activateBtn.addEventListener("click", () => {
    if (!cameraRunning) {
        alert("Please start the camera first!");
        return;
    }

    targetBox = null;
    targetLocked = false;
    targetLost = false;
    targetAppearance = null;
    targetMissedFrames = 0;

    smoothBox = null;
    positionHistory = [];

    selectionMode = true;

    resetTracking();

    statusText.innerText = "TAP THE CUSTOMER TO SELECT";

    speak("Please select your customer.");
});

// Select customer by touching their box
canvas.style.pointerEvents = "auto";
canvas.style.cursor = "crosshair";

canvas.addEventListener("click", (event) => {
    if (!selectionMode || currentPeople.length === 0) return;

    const rect = canvas.getBoundingClientRect();

    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;

    const clickX = (event.clientX - rect.left) * scaleX;
    const clickY = (event.clientY - rect.top) * scaleY;

    const selectedPerson = currentPeople.find(person => {
        const [x, y, width, height] = person.bbox;

        return (
            clickX >= x &&
            clickX <= x + width &&
            clickY >= y &&
            clickY <= y + height
        );
    });

    if (!selectedPerson) {
        statusText.innerText = "PLEASE TAP INSIDE A PERSON BOX";
        return;
    }

    targetBox = [...selectedPerson.bbox];
    targetAppearance = getAppearanceSignature(selectedPerson);

    if (!targetAppearance) {
        statusText.innerText = "PLEASE SELECT CUSTOMER AGAIN";
        speak("Please select the customer again.");
        return;
    }

    targetLocked = true;
    targetLost = false;
    targetMissedFrames = 0;
    selectionMode = false;

    smoothBox = null;
    positionHistory = [];

    resetTracking();

    statusText.innerText = "CUSTOMER ACTIVATED";

    speak("Customer activated. Smart trolley is ready to follow you.");
});

// Release customer
releaseBtn.addEventListener("click", () => {
    selectionMode = false;

    targetBox = null;
    targetLocked = false;
    targetLost = false;
    targetAppearance = null;
    targetMissedFrames = 0;

    smoothBox = null;
    positionHistory = [];

    resetTracking();

    statusText.innerText = "CUSTOMER RELEASED";

    speak("Customer released. Thank you.");
});

// Find the selected customer using position, size and clothing-colour signature.
// A different person should not be accepted just because they enter the camera view.
function findTarget(people) {
    if (!targetBox || !targetAppearance || people.length === 0) {
        return null;
    }

    const oldCenterX = targetBox[0] + targetBox[2] / 2;
    const oldCenterY = targetBox[1] + targetBox[3] / 2;
    const oldArea = targetBox[2] * targetBox[3];

    let bestPerson = null;
    let bestScore = -Infinity;
    let bestAppearance = 0;

    for (const person of people) {
        const [x, y, width, height] = person.bbox;

        const centerX = x + width / 2;
        const centerY = y + height / 2;

        const dx = (centerX - oldCenterX) / canvas.width;
        const dy = (centerY - oldCenterY) / canvas.height;
        const distance = Math.sqrt(dx * dx + dy * dy);

        const newArea = width * height;
        const areaRatio = newArea / Math.max(oldArea, 1);

        if (
            distance > TARGET_MATCH_DISTANCE ||
            areaRatio < 0.30 ||
            areaRatio > 3.0
        ) {
            continue;
        }

        const appearance = getAppearanceSignature(person);

        if (!appearance) continue;

        const appearanceScore = compareAppearance(
            targetAppearance,
            appearance
        );

        // Reject candidates whose clothing colours differ too much.
        if (appearanceScore < TARGET_APPEARANCE_THRESHOLD) {
            continue;
        }

        const positionScore =
            1 - (distance / TARGET_MATCH_DISTANCE);

        const score =
            (appearanceScore * 0.75) +
            (positionScore * 0.25);

        if (score > bestScore) {
            bestScore = score;
            bestPerson = person;
            bestAppearance = appearanceScore;
        }
    }

    if (bestPerson && bestAppearance >= APPEARANCE_UPDATE_THRESHOLD) {
        const newAppearance = getAppearanceSignature(bestPerson);

        if (newAppearance) {
            targetAppearance = targetAppearance.map((oldValue, index) =>
                oldValue * 0.97 + newAppearance[index] * 0.03
            );
        }
    }

    return bestPerson;
}

// YOLO Obstacle Detection
async function detectObstacles() {

    if (!cameraRunning || !obstacleModel || obstacleDetectionRunning) {
        return;
    }

    obstacleDetectionRunning = true;

    try {
        if (video.readyState >= 2) {

            const results = await obstacleModel.predict(video, {
                conf: OBSTACLE_CONFIDENCE
            });

            if (cameraRunning) {

                obstacleResults = results.boxes.filter(box =>
    box.name.toLowerCase() !== "person"
);

obstacleDetected = obstacleResults.length > 0;

if (obstacleDetected) {

    if (!obstacleStopActive) {
        obstacleStopActive = true;

        updateDirection("STOP");

        console.log("OBSTACLE DETECTED - TROLLEY STOPPED");
    }

} else {

    if (obstacleStopActive) {
        obstacleStopActive = false;

        lastSentCommand = "";

        console.log("OBSTACLE CLEARED");
    }
}

                console.log(
                    "Detected Obstacles:",
                    obstacleResults.map(box => box.name)
                );
            }
        }

    } catch (error) {
        console.error("YOLO Detection Error:", error);
    }

    obstacleDetectionRunning = false;
}

// Human detection
async function detectPerson() {
    if (!cameraRunning || detecting) return;

    detecting = true;

    try {
        if (video.readyState >= 2) {
            const predictions = await model.detect(video);

            if (!cameraRunning) {
                detecting = false;
                return;
            }

            ctx.clearRect(0, 0, canvas.width, canvas.height);

            // Draw YOLO obstacle detection boxes
obstacleResults.forEach(box => {

    const x = box.x1;
    const y = box.y1;
    const width = box.x2 - box.x1;
    const height = box.y2 - box.y1;

    ctx.strokeStyle = "#ff4444";
    ctx.lineWidth = 3;

    ctx.strokeRect(x, y, width, height);

    ctx.fillStyle = "#ff4444";
    ctx.font = "18px Arial";

    ctx.fillText(
        box.name + " " + (box.conf * 100).toFixed(0) + "%",
        x,
        y > 25 ? y - 5 : 25
    );
});

            const people = predictions.filter(person =>
                person.class === "person" &&
                person.score >= CONFIDENCE
            );

            currentPeople = people;

            // Selection mode: show all people
            if (selectionMode) {
                people.forEach((person, index) => {
                    drawPerson(
                        person,
                        "#ffff00",
                        "CUSTOMER " + (index + 1) + " - TAP"
                    );
                });

                statusText.innerText =
                    people.length > 0
                        ? "TAP THE CUSTOMER YOU WANT"
                        : "SEARCHING CUSTOMERS";

                updateDirection("STOP");
            }

            // Customer locked
            else if (targetLocked && !targetLost) {
                const person = findTarget(people);

                if (person) {
                    targetMissedFrames = 0;

                    targetBox = [...person.bbox];

                    const smoothPerson = smoothDetection(person);

                    const [x, y, width, height] =
                        smoothPerson.bbox;

                    drawPerson(
                        { bbox: [x, y, width, height] },
                        "#00ffad",
                        "LOCKED CUSTOMER"
                    );

                    const centerX = x + width / 2;

                    positionHistory.push(centerX);

                    if (positionHistory.length > HISTORY_SIZE) {
                        positionHistory.shift();
                    }

                    const averageX =
                        positionHistory.reduce(
                            (sum, value) => sum + value, 0
                        ) / positionHistory.length;

                    const newDirection =
                        calculateDirection(averageX);

                    const finalDirection =
                        getStableDirection(newDirection);

                   if (!obstacleStopActive) {
    updateDirection(finalDirection);
    statusText.innerText = "CUSTOMER ACTIVATED - FOLLOWING";
} else {
    updateDirection("STOP");
    statusText.innerText = "OBSTACLE DETECTED - STOPPING";
}
                } else {
                    targetMissedFrames++;

                    // Stop immediately whenever the selected customer is not matched.
                    updateDirection("STOP");

                    if (targetMissedFrames >= TARGET_MISS_LIMIT) {
                        targetLost = true;

                        statusText.innerText =
                            "CUSTOMER LOST - TROLLEY STOPPED";
                    } else {
                        statusText.innerText =
                            "SEARCHING FOR LOCKED CUSTOMER";
                    }
                }
            }

            // No customer selected
            else {
                updateDirection("STOP");

                if (targetLost) {
                    statusText.innerText =
                        "CUSTOMER LOST - ACTIVATE AGAIN";
                } else {
                    statusText.innerText =
                        "NO CUSTOMER ACTIVATED";
                }
            }
        }

    } catch (error) {
        console.error(error);
        updateDirection("STOP");
        statusText.innerText = "DETECTION ERROR!";
    }

    detecting = false;

   if (cameraRunning) {

    setTimeout(detectPerson, 100);

    if (!obstacleDetectionRunning) {
        setTimeout(detectObstacles, OBSTACLE_DETECTION_INTERVAL);
    }
}
}

// Load model
loadModel();

// Connect ESP32 using Bluetooth
connectBtn.addEventListener("click", async () => {
    try {
        connectBtn.innerText = "Connecting...";

        bluetoothDevice = await navigator.bluetooth.requestDevice({
            filters: [{ name: "SMART_CART" }],
            optionalServices: [
                "6e400001-b5a3-f393-e0a9-e50e24dcca9e"
            ]
        });

        const server = await bluetoothDevice.gatt.connect();

        const service = await server.getPrimaryService(
            "6e400001-b5a3-f393-e0a9-e50e24dcca9e"
        );

        bluetoothCharacteristic = await service.getCharacteristic(
            "6e400002-b5a3-f393-e0a9-e50e24dcca9e"
        );

        // Receive ESP32 sensor data
sensorCharacteristic = await service.getCharacteristic(SENSOR_UUID);

await sensorCharacteristic.startNotifications();

sensorCharacteristic.addEventListener(
    "characteristicvaluechanged",
    handleSensorData
);

        connectBtn.innerText = "ESP32 CONNECTED";

        alert("ESP32 Bluetooth Connected!");

    } catch (error) {
        console.error(error);

        connectBtn.innerText = "CONNECT ESP32";

        alert("Bluetooth Connection Failed: " + error.message);
    }
});
