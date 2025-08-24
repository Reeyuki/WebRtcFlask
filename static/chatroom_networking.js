const sleep = ms => new Promise(r => setTimeout(r, ms));

var myID;
var _peer_list = {};
var socket = io();
var camera_allowed = false; 
var mediaConstraints = {
    audio: true,
    video: {}
};

socket.on("disconnect", (reason, details) => {
    console.log('Disconnected from server.', reason);
});

document.addEventListener("DOMContentLoaded", (event) => {
    startCamera();
});

function startCamera() {
    navigator.mediaDevices.getUserMedia(mediaConstraints)
    .then((stream) => {
        myVideo.srcObject = stream;
        camera_allowed = true;
        setAudioMuteState(audioMuted);                
        setVideoMuteState(videoMuted);
        
        // Wait a bit to ensure video is ready before connecting
        setTimeout(() => {
            socket.connect();
        }, 500);
    })
    .catch((error) => {
        console.error("Error starting camera:", error);
    });
}

socket.on("connect", () => {
    console.log("socket connected....");
    // Add a small delay to ensure everything is ready
    setTimeout(() => {
        socket.emit("join-room", {"room_id": myRoomID, "name": myName});
    }, 100);
});

socket.on("user-connect", (data) => {
    console.log("user-connect ", data);
    let peer_id = data["sid"];
    let display_name = data["name"];
    _peer_list[peer_id] = undefined; 
    addVideoElement(peer_id, display_name);
});

socket.on("user-disconnect", (data) => {
    console.log("user-disconnect ", data);
    let peer_id = data["sid"];
    closeConnection(peer_id);
    removeVideoElement(peer_id);
});

socket.on("user-list", (data) => {
    console.log("user list received ", data);
    myID = data["my_id"];
    if ("list" in data) {
        let recvd_list = data["list"];  
        
        for(let peer_id in recvd_list) {
            let display_name = recvd_list[peer_id];
            _peer_list[peer_id] = undefined;
            addVideoElement(peer_id, display_name);
        } 
        
        // Add delay before starting WebRTC to ensure all users are added
        setTimeout(() => {
            start_webrtc();
        }, 1000);
    }    
});

function closeConnection(peer_id) {
    if (_peer_list.hasOwnProperty(peer_id) && _peer_list[peer_id]) {
        _peer_list[peer_id].close();
        _peer_list[peer_id].onicecandidate = null;
        _peer_list[peer_id].ontrack = null;
        _peer_list[peer_id].onnegotiationneeded = null;
        delete _peer_list[peer_id];
    } else {
        console.warn(`Peer connection for peer_id ${peer_id} does not exist.`);
    }
}

function log_user_list() {
    for(let key in _peer_list) {
        console.log(`${key}: ${_peer_list[key]}`);
    }
}

//---------------[ webrtc ]--------------------    
var PC_CONFIG = {
    iceServers: [
        { 
            urls: [
                'stun:stun.l.google.com:19302', 
                'stun:stun1.l.google.com:19302',
                'stun:stun2.l.google.com:19302'
            ]
        }
    ],
    iceCandidatePoolSize: 10
};

function log_error(e) { 
    console.log("[ERROR] ", e); 
}

function sendViaServer(data) { 
    socket.emit("data", data); 
}

socket.on("data", (msg) => {
    switch(msg["type"]) {
        case "offer":
            handleOfferMsg(msg);
            break;
        case "answer":
            handleAnswerMsg(msg);
            break;
        case "new-ice-candidate":
            handleNewICECandidateMsg(msg);
            break;
    }
});

function start_webrtc() {
    console.log("Starting WebRTC connections...");
    
    // Only initiate connections to peers with higher IDs to avoid duplicate connections
    for(let peer_id in _peer_list) {
        if(peer_id != myID && peer_id > myID) {
            setTimeout(() => {
                invite(peer_id);
            }, 100);
        }
    }
}

function createBlackStream(fps = 1) {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    const width = 640;
    const height = 480;
    canvas.width = width;
    canvas.height = height;

    const stream = canvas.captureStream(fps);

    function drawBlackFrame() {
        context.fillStyle = 'black';
        context.fillRect(0, 0, width, height);
    }

    drawBlackFrame();
    setInterval(drawBlackFrame, 5000); 

    return stream;
}

async function invite(peer_id) {
    console.log(`Invite function called with peer_id: ${peer_id} and myID: ${myID}`);

    if (_peer_list[peer_id]) {
        console.log("[Not supposed to happen!] Attempting to start a connection that already exists!");
        return;
    } 
    
    if (peer_id === myID) {
        console.log("[Not supposed to happen!] Trying to connect to self!");
        return;
    } 

    console.log(`Creating peer connection for <${peer_id}> ...`);
    createPeerConnection(peer_id);

    let local_stream = getStream();
    if(local_stream) {
        local_stream.getTracks().forEach((track) => {
            _peer_list[peer_id].addTrack(track, local_stream);
        });
    }
}

function createPeerConnection(peer_id) {
    _peer_list[peer_id] = new RTCPeerConnection(PC_CONFIG);

    _peer_list[peer_id].onicecandidate = (event) => {
        handleICECandidateEvent(event, peer_id);
    };
    
    _peer_list[peer_id].ontrack = (event) => {
        handleTrackEvent(event, peer_id);
    };
    
    _peer_list[peer_id].onnegotiationneeded = () => {
        handleNegotiationNeededEvent(peer_id);
    };

    // Add connection state monitoring
    _peer_list[peer_id].oniceconnectionstatechange = () => {
        console.log(`ICE connection state for ${peer_id}: ${_peer_list[peer_id].iceConnectionState}`);
        if (_peer_list[peer_id].iceConnectionState === 'failed') {
            console.log(`Connection failed for ${peer_id}, attempting restart...`);
            // Optionally restart ICE
            _peer_list[peer_id].restartIce();
        }
    };
}

function handleNegotiationNeededEvent(peer_id) {
    console.log(`Negotiation needed for ${peer_id}`);
    
    _peer_list[peer_id].createOffer()
    .then((offer) => {
        return _peer_list[peer_id].setLocalDescription(offer);
    })
    .then(() => {
        console.log(`Sending offer to <${peer_id}> ...`);
        sendViaServer({
            "sender_id": myID,
            "target_id": peer_id,
            "type": "offer",
            "sdp": _peer_list[peer_id].localDescription
        });
    })
    .catch(log_error);
} 

function getStream() {
    if(myVideo && myVideo.srcObject) {
        return myVideo.srcObject;
    }
    return null;
}

function handleOfferMsg(msg) {   
    let peer_id = msg['sender_id'];
    console.log(`Offer received from <${peer_id}>`);
    
    // Create peer connection if it doesn't exist
    if (!_peer_list[peer_id]) {
        createPeerConnection(peer_id);
    }
    
    let desc = new RTCSessionDescription(msg['sdp']);
    
    _peer_list[peer_id].setRemoteDescription(desc)
    .then(() => {
        let local_stream = getStream();
        if(local_stream) {
            local_stream.getTracks().forEach((track) => {
                _peer_list[peer_id].addTrack(track, local_stream);
            });
        }
    })
    .then(() => {
        return _peer_list[peer_id].createAnswer();
    })
    .then((answer) => {
        return _peer_list[peer_id].setLocalDescription(answer);
    })
    .then(() => {
        console.log(`Sending answer to <${peer_id}> ...`);
        sendViaServer({
            "sender_id": myID,
            "target_id": peer_id,
            "type": "answer",
            "sdp": _peer_list[peer_id].localDescription
        });
    })
    .catch(log_error);
}

function handleAnswerMsg(msg) {
    let peer_id = msg['sender_id'];
    console.log(`Answer received from <${peer_id}>`);
    
    if (!_peer_list[peer_id]) {
        console.error(`No peer connection exists for ${peer_id}`);
        return;
    }
    
    let desc = new RTCSessionDescription(msg['sdp']);
    _peer_list[peer_id].setRemoteDescription(desc)
    .catch(log_error);
}

function handleICECandidateEvent(event, peer_id) {
    if(event.candidate) {
        sendViaServer({
            "sender_id": myID,
            "target_id": peer_id,
            "type": "new-ice-candidate",
            "candidate": event.candidate
        });
    }
}

function handleNewICECandidateMsg(msg) {
    let peer_id = msg["sender_id"];
    console.log(`ICE candidate received from <${peer_id}>`);
    
    if (!_peer_list[peer_id]) {
        console.error(`No peer connection exists for ${peer_id}`);
        return;
    }
    
    var candidate = new RTCIceCandidate(msg.candidate);
    _peer_list[peer_id].addIceCandidate(candidate)
    .catch(log_error);
}

function handleTrackEvent(event, peer_id) {
    console.log(`Track event received from <${peer_id}>`);
    
    if(event.streams && event.streams.length > 0) {
        let videoObj = getVideoObj(peer_id);
        if(videoObj) {
            videoObj.srcObject = event.streams[0];
        }
    }
}