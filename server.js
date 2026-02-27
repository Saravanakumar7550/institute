// server.js
import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import cors from 'cors';

const app = express();
app.use(cors());

const server = createServer(app);
const io = new Server(server, {
    cors: {
        origin: ["http://127.0.0.1:8000", "http://localhost:8000"],
        methods: ["GET", "POST"],
        credentials: true
    },
    transports: ['websocket', 'polling'],
    pingTimeout: 60000,
    pingInterval: 25000
});

// Store active sessions with detailed info
const sessions = new Map(); // sessionId -> Map of participants
const chatHistory = new Map(); // sessionId -> array of messages
const socketToUser = new Map(); // socketId -> user info

io.on('connection', (socket) => {
    console.log(`\n✅ New client connected: ${socket.id} at ${new Date().toLocaleTimeString()}`);

    // Handle joining a session
    socket.on('join-session', (data) => {
        const { sessionId, userId, userName, isTeacher } = data;
        
        console.log(`\n📌 ${userName} (${userId}) joining session: ${sessionId}`);
        console.log(`   👤 Role: ${isTeacher ? 'Teacher' : 'Student'}`);
        
        socket.join(sessionId);
        
        // Store user info
        const userInfo = { 
            sessionId, 
            userId, 
            userName, 
            isTeacher,
            socketId: socket.id,
            joinedAt: new Date().toISOString()
        };
        socket.data = userInfo;
        socketToUser.set(socket.id, userInfo);

        // Initialize session if needed
        if (!sessions.has(sessionId)) {
            sessions.set(sessionId, new Map());
            chatHistory.set(sessionId, []);
            console.log(`   🆕 New session created: ${sessionId}`);
        }
        
        const session = sessions.get(sessionId);
        
        // Check if user already exists in session
        if (!session.has(userId)) {
            // Add participant to session
            session.set(userId, {
                userName,
                isTeacher,
                socketId: socket.id,
                joinedAt: new Date().toISOString(),
                audioEnabled: false,
                videoEnabled: false
            });
            
            console.log(`   ✅ ${userName} added to session`);
        } else {
            // Update existing user's socket ID
            const existingUser = session.get(userId);
            existingUser.socketId = socket.id;
            session.set(userId, existingUser);
            console.log(`   🔄 ${userName} reconnected to session`);
        }

        // Send current participants to the new user
        const participants = [];
        session.forEach((value, key) => {
            participants.push({
                userId: key,
                userName: value.userName,
                isTeacher: value.isTeacher
            });
        });
        
        console.log(`   👥 Sending participants list (${participants.length} users):`, 
            participants.map(p => p.userName).join(', '));
        
        // Send session info to new user
        socket.emit('session-info', {
            participants: participants,
            chatHistory: chatHistory.get(sessionId) || [],
            participantCount: session.size,
            isTeacher: isTeacher
        });

        // Notify others about new user (including teacher)
        const joinData = {
            userId,
            userName,
            isTeacher
        };
        
        console.log(`   📢 Notifying others in session about ${userName}`);
        socket.to(sessionId).emit('participant-joined', joinData);
        
        // Update participant count for everyone
        const count = session.size;
        console.log(`   🔢 Broadcasting participant count: ${count}`);
        io.to(sessionId).emit('participant-count', count);
    });

    // Handle WebRTC signaling
    socket.on('signal', (data) => {
        const { to, signal } = data;
        
        const fromUser = socket.data;
        if (!fromUser) return;
        
        const session = sessions.get(fromUser.sessionId);
        if (session) {
            const targetUser = session.get(to);
            if (targetUser && targetUser.socketId) {
                console.log(`📡 Signal from ${fromUser.userName} to ${to}`);
                io.to(targetUser.socketId).emit('signal', {
                    from: fromUser.userId,
                    fromName: fromUser.userName,
                    signal: signal
                });
            }
        }
    });

    // Handle chat messages
    socket.on('chat-message', (data) => {
        const { sessionId, message } = data;
        const fromUser = socket.data;
        
        if (!fromUser) return;
        
        const messageData = {
            userId: fromUser.userId,
            userName: fromUser.userName,
            message: message,
            timestamp: new Date().toISOString()
        };
        
        console.log(`💬 ${fromUser.userName}: ${message.substring(0, 30)}`);
        
        // Save to chat history
        if (chatHistory.has(sessionId)) {
            chatHistory.get(sessionId).push(messageData);
            if (chatHistory.get(sessionId).length > 100) {
                chatHistory.get(sessionId).shift();
            }
        }
        
        io.to(sessionId).emit('chat-message', messageData);
    });

    // Handle recording started
    socket.on('recording-started', (data) => {
        const { sessionId } = data;
        const fromUser = socket.data;
        
        console.log(`🔴 Recording started in session ${sessionId} by ${fromUser?.userName}`);
        
        io.to(sessionId).emit('recording-status', {
            isRecording: true,
            userId: fromUser?.userId,
            userName: fromUser?.userName
        });
    });

    // Handle recording stopped
    socket.on('recording-stopped', (data) => {
        const { sessionId } = data;
        const fromUser = socket.data;
        
        console.log(`⏹️ Recording stopped in session ${sessionId} by ${fromUser?.userName}`);
        
        io.to(sessionId).emit('recording-status', {
            isRecording: false,
            userId: fromUser?.userId,
            userName: fromUser?.userName
        });
    });

    // Handle raise hand
    socket.on('raise-hand', (data) => {
        const { sessionId } = data;
        const fromUser = socket.data;
        
        if (!fromUser) return;
        
        console.log(`✋ ${fromUser.userName} raised hand`);
        
        io.to(sessionId).emit('participant-raised-hand', {
            userId: fromUser.userId,
            userName: fromUser.userName
        });
    });

    // Handle participant status (mic/camera)
    socket.on('participant-status', (data) => {
        const { sessionId, userId, audioEnabled, videoEnabled } = data;
        
        const session = sessions.get(sessionId);
        if (session && session.has(userId)) {
            const user = session.get(userId);
            user.audioEnabled = audioEnabled;
            user.videoEnabled = videoEnabled;
            
            socket.to(sessionId).emit('participant-status-update', {
                userId,
                audioEnabled,
                videoEnabled
            });
        }
    });

    // Handle end class
    socket.on('end-class', (data) => {
        const { sessionId } = data;
        const fromUser = socket.data;
        
        if (fromUser?.isTeacher) {
            console.log(`🏁 Class ended for session ${sessionId} by teacher ${fromUser.userName}`);
            
            io.to(sessionId).emit('class-ended', {
                message: 'Class has ended',
                endedBy: fromUser.userName
            });
            
            // Clean up
            sessions.delete(sessionId);
            chatHistory.delete(sessionId);
        }
    });

    // Handle disconnection
    socket.on('disconnect', () => {
        const userInfo = socketToUser.get(socket.id);
        
        if (userInfo) {
            const { sessionId, userId, userName, isTeacher } = userInfo;
            
            console.log(`\n❌ User disconnected: ${userName} (${userId}) - Socket: ${socket.id}`);
            
            if (sessionId && sessions.has(sessionId)) {
                const session = sessions.get(sessionId);
                
                if (session && session.has(userId)) {
                    session.delete(userId);
                    
                    // Notify others
                    socket.to(sessionId).emit('participant-left', {
                        userId,
                        userName,
                        isTeacher
                    });
                    
                    // Update participant count
                    const count = session.size;
                    io.to(sessionId).emit('participant-count', count);
                    
                    console.log(`   👋 ${userName} left session ${sessionId}`);
                    console.log(`   👥 Remaining participants: ${count}`);
                    
                    // Clean up empty session
                    if (session.size === 0) {
                        sessions.delete(sessionId);
                        chatHistory.delete(sessionId);
                        console.log(`   🗑️ Session ${sessionId} removed (empty)`);
                    }
                }
            }
            
            socketToUser.delete(socket.id);
        } else {
            console.log(`❌ Unknown client disconnected: ${socket.id}`);
        }
    });

    // Handle errors
    socket.on('error', (error) => {
        console.error(`❌ Socket error for ${socket.id}:`, error);
    });
});

// Health check endpoint
app.get('/health', (req, res) => {
    const sessionInfo = {};
    sessions.forEach((users, id) => {
        const participants = [];
        users.forEach((value, key) => {
            participants.push({
                userId: key,
                userName: value.userName,
                isTeacher: value.isTeacher
            });
        });
        sessionInfo[id] = {
            count: users.size,
            participants: participants
        };
    });
    
    res.json({
        status: 'running',
        timestamp: new Date().toISOString(),
        uptime: process.uptime(),
        sessions: sessionInfo,
        connections: io.engine.clientsCount,
        socketToUser: Array.from(socketToUser.entries()).map(([socketId, info]) => ({
            socketId,
            userName: info.userName,
            sessionId: info.sessionId
        }))
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
    console.log('\n' + '='.repeat(60));
    console.log('🚀 WEBSOCKET SERVER RUNNING');
    console.log('='.repeat(60));
    console.log(`📡 Port: ${PORT}`);
    console.log(`🔗 URL: http://localhost:${PORT}`);
    console.log(`💚 Health: http://localhost:${PORT}/health`);
    console.log('='.repeat(60) + '\n');
});